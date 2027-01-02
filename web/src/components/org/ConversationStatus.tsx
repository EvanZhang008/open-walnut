/**
 * A thread card's status in its head and each box's own (experiment threads_conversation_status;
 * conversation-status.ts holds the rule and the one table): the product's status look (NoticeStatus, a
 * dot and a word), never a style of its own.
 */
import { cloneElement, isValidElement, useMemo, useRef, useState, type ReactNode } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { useExperimental } from '@/hooks/useExperimental';
import { NoticeStatus } from '@/components/common/NoticeCard';
import { pointInTime, pointInTimeBrief } from '@/utils/time';
import { endedWord, type Ended } from './decision-ended';
import { ACK_WORD, REPLIED_WORD } from './stay-words';
import { useLostMarked } from './undelivered-answers';
import { boxStatusOf, cardHeadStatus, conversationsOf, headBadgeOf, heldHeadStatus, STATUS_LOOK, withGaveSaid, withSnoozesOf, withWhatCame, type HeadStatus, type ServedStatus5, type ThreadConversations } from './conversation-status';
import { placeOnly } from './ack-stay-place';
import { headLeft, pressesIn } from './stay-head-part';
import { DECISION_BOX, ackedStay, greyedOn, type AckStays } from './ack-stay';
import { useAckStaysOf } from './ack-stay-store';
import { StayRing } from './stay-ring';
import type { ThreadBadge } from './thread-badge';
import type { LastAnswer } from './last-answer';
import { bodyWithoutHead, headTldrOf, heldTldrOf, type CardDrawn, type HeldTldr } from './thread-tldr';
import '@/styles/thread-card-boxes.css';
import '@/styles/org-threads.css';
import { useCardIds } from './card-ids';
import { useLightCard } from './light-card';
import { ThreadTitle } from './thread-words-edit';
import type { OrgThreadsState } from './useOrgThreads';

/**
 * What a card draws of the parts this switch adds (its conversations' status words, its Description
 * row), `value` as the card drew it just before his press while his stay on thread `id` holds (its
 * list's store: none outside a list), `value` itself otherwise. His press is itself a write: it can
 * file the thread's first numbered requests (a thread that drew no status words), mark replies read
 * (a word changes, a summary read moves into a Description row), so what is drawn from the row now
 * would come, go or change under his hand and move or resize the card he pressed (2026-12-18: 16 to
 * 47 px on five stay walks). The stay ends: drawn from the row again, as every other part of the card.
 * `grey`: held only while the card is drawn as at his press, not once news made it live again with
 * just its place held (ack-stay-place.ts placeOnly), or what he read before it greyed (placeWithReads): a status word is about what the card draws now.
 * After his Undo it is held as before (`undone`): the card stands as it was, and nothing on it moves. So is one the Undo of his
 * Clear all greyed again (`back`): held by what the row says by then, what he had acknowledged was no message to grey (2026-12-26).
 * The status alone (`grey`): words rewritten while the card was off his list come back as they are now.
 */
export function useStayHeld<T>(id: string, value: T, { grey = false }: { grey?: boolean } = {}): T {
  const held = useAckStaysOf((m) => { const s = id ? m.stays.get(id) : undefined; return !!s && !(grey && (placeOnly(s) || (!!s.news && !s.whole)) && !s.undone); });
  // Derived from the last render (React's "information from previous renders"), as CardHeadName's line.
  const [was, setWas] = useState(value);
  const back = useAckStaysOf((m) => grey && !!id && !!m.stays.get(id)?.back);
  // As the last stay here held it, and whether one does now.
  const last = useRef<{ value: T; held: boolean } | null>(null);
  const drawn = !held ? value : back && last.current && !last.current.held ? last.current.value : was;
  if (held) last.current = { value: drawn, held };
  else if (last.current?.held) last.current = { ...last.current, held };
  if (was !== drawn) setWas(() => drawn);
  return drawn;
}

/**
 * The live state a card's head reads (card-live-thread.ts liveHeadOf): `live`, or null while his reply
 * or choice on the decision of thread `id` holds the card as at his press (ack-stay-draw.ts drawStays;
 * a stay with `said`). The turn his reply starts writes words at once, and the head read them as
 * Working under his hand (2026-12-18: "Needs you" turned "Working" while another box still waited;
 * with the switch on the stored conversations went too). Its own word comes when the stay ends.
 */
export function useStayLive<L>(id: string, live: L | null): L | null {
  const said = useAckStaysOf((m) => !!id && !!m.stays.get(id)?.said);
  return said ? null : live;
}

/** The card greyed whole: by his words on it (his pick on another card that asks the same is one: `there`), by its own Acknowledge, or by another press (a Snooze, an Approve, its ×), which leaves the thread where it stood. */
const WHOLE = { card: 'whole card', acks: 'whole acks', other: 'whole', acked: 'whole acked' } as const;
const isWhole = (done: string): boolean => done === WHOLE.card || done === WHOLE.acks || done === WHOLE.other || done === WHOLE.acked;
/** Before the boxes of a card whose last press is still out. */
const OUT = 'out ';
/**
 * What his presses in this visit did on card `id`, for its head, as one string, so another card's press or
 * another field of the stay draws no card anew: nothing (a card held for its place alone is drawn live: what it
 * asks, it asks), the card greyed whole (WHOLE), or the presses that greyed its boxes, one a line (stay-head-part.ts pressesIn), his press on the last still out or not (OUT). Pure.
 */
export function doneOn(m: AckStays, id: string): string {
  const s = id ? m.stays.get(id) : undefined;
  if (!s || placeOnly(s)) return '';
  if (s.whole && ackedStay(s)) return WHOLE.acked;
  if (s.whole) return s.said && (s.pressWords?.length || s.there) ? WHOLE.card : s.word || s.snoozed || s.folded || s.gone ? WHOLE.other : WHOLE.acks;
  // Not one he only wrote from: his Reply read what the list says it read (ack-stay.ts greyedOn).
  return (s.pending ? OUT : '') + greyedOn(s).filter((p) => s.boxes.has(p.id)).map((p) => JSON.stringify(p)).join('\n');
}

/**
 * Only messages he read are greyed on the card (doneOn), no answer of his to its decision: the rest of the card is live, so
 * its head says what is left on it on either design (threads_keys_below or not). 2026-12-24: the agent asked a decision on
 * a card with one greyed message; its box said Need you to decide and the head went on saying Need you to read. Pure.
 */
export const readsOnly = (done: string): boolean => !!done && !isWhole(done) && !pressesIn(done).some((p) => p.id === DECISION_BOX);

/** The thread's conversations as they are now (useConversations holds them through his stay). */
function useConversationsNow(t: OrgThread | undefined): ThreadConversations | null {
  const on = useExperimental('threads_conversation_status');
  return useMemo(() => (on && t ? conversationsOf(t) : null), [on, t]);
}

/** The thread's conversations with the switch on and request data stored; else null (the card as before). Held while his stay greys it: an answer that came on a decision he asked about read "Need you to decide" till his next click (2026-12-22). A message he puts aside, or brings back, says so at once all the same (withSnoozesOf), and one that comes since is his to read at once (withWhatCame). */
export function useConversations(t: OrgThread | undefined): ThreadConversations | null {
  const now = useConversationsNow(t);
  const held = useStayHeld(t?.id ?? '', now, { grey: true });
  return useMemo(() => withWhatCame(withGaveSaid(withSnoozesOf(held, now), now), now), [held, now]);
}

/**
 * The status a card's head says (cardHeadStatus), or null with none. While his stay greys the card or a box of it, held but for what he has done
 * (heldHeadStatus): so it is read from the thread as it is now, never from the held conversations.
 * `was`: what it said at his press, when that is another word: the new one takes its room (ThreadState). With a
 * message put aside, what it says once that comes back: his Snooze, its end and its time over move no title.
 */
export function useHeadStatus(t: OrgThread | undefined): { status: HeadStatus; was?: HeadStatus } | null {
  const c = useConversationsNow(t);
  const below = useExperimental('threads_keys_below');
  const closed = !!t?.closed;
  const id = t?.id ?? '';
  const done = useAckStaysOf((m) => doneOn(m, id));
  const whole = isWhole(done), out = done.startsWith(OUT);
  const pressed = useMemo(() => (done && !whole ? pressesIn(done) : null), [done, whole]);
  // What his presses leave on it, from the one status list (stay-head-part.ts): the head says it from his press on, his
  // Acknowledge of the last message or of the whole card too, before the server has answered.
  const left = useMemo(() => (t && c?.of && (below || readsOnly(done)) ? headLeft(t, done === WHOLE.card ? 'card' : done === WHOLE.acks ? 'acks' : done === WHOLE.acked ? 'acked' : pressed) : null), [t, c, below, done, pressed]);
  const now = c ? (below && c.of ? cardHeadStatus(c, { closed, left }) : c.status) : null;
  const atPress = useStayHeld(id, now, { grey: true });
  const held = atPress === now && !left ? now : heldHeadStatus(atPress, now, left);
  // His press is out and what it leaves is not known: the head goes on saying what it said, never the word from before an earlier press.
  const [last, setLast] = useState(held);
  const status = out && !left ? last ?? held : held;
  if (last !== status) setLast(() => status);
  const back = below && c?.of && Object.values(c.of.status5.messages).includes('wait') ? (c.of.state === 'needs' ? 'decide' : 'read') : null;
  // The room at his press (its word's, or the wider one kept for it) outlives the grey and what he put aside: with less of it the name wrapped anew (390 px: 23 px).
  const room = useStayHeld(id, back ?? now);
  const was = below && room && room !== status ? room : atPress && atPress !== status ? atPress : back;
  return useMemo(() => (status ? { status, ...(was && was !== status ? { was } : {}) } : null), [status, was]);
}

/**
 * The card head's badge (headBadgeOf), the same object while its inputs hold (a card's badge is made anew
 * on every render: the memo reads its fields). With no conversations (the switch off, no request data,
 * or `null` handed in while a reply is written: the live word wins), the badge as it came.
 */
export function useHeadBadge<B extends ThreadBadge | null>(badge: B, c: { status: HeadStatus; was?: HeadStatus } | null): B {
  const status = badge && c ? c.status : null;
  const was = c?.was;
  const { group, label, dot, stands, went } = badge ?? {};
  const made = useMemo(() => (status && group && label !== undefined && dot !== undefined ? headBadgeOf({ group, label, dot, ...(stands ? { stands } : {}), ...(went ? { went } : {}) }, { status, ...(was ? { was } : {}) }) : null), [went, group, label, dot, stands, status, was]);
  return (made ?? badge) as B;
}

type BoxStatus = NonNullable<ReturnType<typeof boxStatusOf>>;
/** `brief`: a time of today is its clock alone (the lighter card: "Snoozed until 2:33 PM"). */
export const boxWord = ({ status, until, ended }: BoxStatus, now: number, brief = false): string => (ended && status === 'acknowledged' ? endedWord(ended) : until ? `${STATUS_LOOK[status].word} until ${(brief ? pointInTimeBrief : pointInTime)(until, { now })}` : STATUS_LOOK[status].word);

/** A box's own status: its dot and word, a snoozed one with the time it comes back. The one element every card's box draws it with. `room`: the word whose room it takes. */
export function ConversationWord({ now, room, brief, ring, ...s }: BoxStatus & { now: number; room?: string; brief?: boolean; /** The time its grey has left, right after the word, in the room kept beside it. */ ring?: ReactNode }) {
  const word = boxWord(s, now, brief);
  // One that is history says nothing of itself (decision-ended.ts), and holds the room of the word it had.
  if (!word) return room ? <WordRoom s={s} word={room} /> : null;
  return (
    <span className="org-conversation-status" data-testid="org-conversation-status" data-status={s.status} data-ended={s.ended?.how}>
      <NoticeStatus tone={STATUS_LOOK[s.status].tone} whole>{room && room !== word ? <span className="org-thread-state-stay" data-was={room}><span>{word}{ring}</span></span> : <>{word}{ring}</>}</NoticeStatus>
    </span>
  );
}

/** What he picked (`kept`, "Chose ..."; "Replied": words of his own) on a card in the chat: a narrow one says that he replied, and its marked row says which. */
export const RepliedChose = ({ kept }: { kept: string }) => kept === ACK_WORD ? <>{ACK_WORD}</> : <>{REPLIED_WORD}{kept !== REPLIED_WORD && <span className="chat-lighter-chose"> ({kept})</span>}</>;
/** The same in the last row of its decision, in the element every status of a message has. */
export const ChoiceStatus = ({ kept }: { kept: string }) => <span className="org-conversation-status" data-testid="org-conversation-status" data-says=""><NoticeStatus tone="muted" title={kept}><RepliedChose kept={kept} /></NoticeStatus></span>;

/** `word` without the option he picked: on the head of an open Request, whose option is marked below, a long one took the name's room (2026-12-27, 390 px). */
export function withoutPick(word: ReactNode): ReactNode {
  if (!isValidElement<Partial<BoxStatus> & { s?: BoxStatus | null }>(word)) return word;
  const bare = ({ pick: _pick, ...ended }: Ended): Ended => ended, { ended, s } = word.props;
  return word.type === ConversationWord && ended?.pick ? cloneElement(word, { ended: bare(ended) })
    : word.type === ConversationWordKept && s?.ended?.pick ? cloneElement(word, { s: { ...s, ended: bare(s.ended) } }) : word;
}

/** The room of a word in its row: of one that waits on him, that of the longest word his press leaves in its place, so nothing beside it moves then. */
const wordRoom = (s: BoxStatus, now: number, after: string, brief?: boolean): string => {
  const word = boxWord(s, now, brief);
  return STATUS_LOOK[s.status].tone === 'error' && word.length < after.length ? after : word;
};

const HIS_CHOICE: readonly string[] = [DECISION_BOX];

/**
 * ConversationWord in its message's last row (threads_keys_below): while a stay is on card `id` its room never gets smaller,
 * whatever it says now or with no word left, so the time beside it stands: the word it said at the press, or a longer one a later
 * press put there. Answering a snoozed decision makes the server drop the Snooze's end, and the shorter word would otherwise
 * move the time to the left.
 */
export function ConversationWordKept({ id, s, now, brief, choice, after = STATUS_LOOK.acknowledged.word }: { id: string; s: BoxStatus | null; now: number; /** It is the card's decision: once greyed, the time the choice has left stands after its word (stay-ring.tsx). */ choice?: boolean; /** As boxWord. */ brief?: boolean; /** The longest word a press leaves in its place. */ after?: string }) {
  const first = useStayHeld(id, s), stays = useAckStaysOf((m) => !!id && m.stays.has(id));
  const said = s && { s, word: wordRoom(s, now, after, brief) }, [most, setMost] = useState(said);
  const room = stays && most && most.word.length >= (said?.word.length ?? 0) ? most : said;
  if (most?.word !== room?.word) setMost(() => room);
  // While the stay holds that room the picked option is said beside it, by the answer's own label: the word here never grows.
  if (s) return <ConversationWord {...s} {...(s.ended && first !== s ? { ended: { how: s.ended.how } } : {})} now={now} {...(brief ? { brief } : {})} room={room!.word} {...(choice ? { ring: <StayRing threadId={id} names={HIS_CHOICE} row /> } : {})} />;
  return room && <WordRoom s={room.s} word={room.word} />;
}

/** The room of `word` in its row, with nothing said in it. */
const WordRoom = ({ s, word }: { s: BoxStatus; word: string }) => (word ? <span className="org-conversation-status" aria-hidden="true" data-live-room="" style={{ visibility: 'hidden' }}><NoticeStatus tone={STATUS_LOOK[s.status].tone} whole>{word}</NoticeStatus></span> : null);

/** The switch alone: every card's head names its thread with its title and TLDR (amendment 1), request data or not. */
export const useCardNames = (): boolean => useExperimental('threads_conversation_status');

/** What a card head reads its line from (CardHeadName's props, useHeadLine). */
export interface HeadLineOf { ask?: string; drawn: CardDrawn; desc?: { at?: string } | null; hold?: boolean; /** What he answered last, on a lighter card (last-answer.ts useLastAnswer). */ answer?: LastAnswer | undefined }

/**
 * The line a card head draws (headTldrOf, held as it was while `hold`: heldTldrOf), with the switch
 * on; else null. A card calls it once and hands the line both to its CardHeadName (`line`) and to the
 * replies drawn under it (thread-card-text.tsx CardHeadLine), so a box drops its opening only while
 * the head draws that very sentence (review r1 of 2026-12-19: a held head drew nothing while the box
 * dropped the new latest, read nowhere). `off`: not read (a head handed its line).
 */
export function useHeadLine(given: OrgThread | null | undefined, { ask, drawn, desc, hold = false, answer }: HeadLineOf, off = false): string | null {
  const t = useLostMarked(given);
  const on = useCardNames() && !!t && !off, light = useLightCard();
  // The card makes its list anew on every render: the memo reads its words.
  const said = [...drawn, drawn.decisionWords, drawn.descriptionWords, ...(drawn.questionWords ?? []), ...(drawn.replyWords ?? [])].map((d) => d ?? '').join('\u0000');
  // Only the description's time is read (freshLatest): the memo keys on it.
  const descAt = desc?.at;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `said` stands for `drawn`
  const now = useMemo(() => (on ? headTldrOf(t!, { ...(ask ? { ask } : {}), drawn, desc: { ...(descAt ? { at: descAt } : {}) }, answer }) : null), [on, t, ask, said, descAt, answer]);
  // Derived from the last render (React's "information from previous renders").
  const [was, setWas] = useState<HeldTldr>({ held: false, line: null });
  const words = drawn.decisionWords?.trim() || null;
  const tldr = heldTldrOf(was, now, hold, words);
  // The lighter card's box draws them whole, whatever the head says.
  const leftOut = !light && words && tldr && bodyWithoutHead(words, tldr) !== words ? words : null;
  if (was.held !== hold || was.line !== tldr || (was.leftOut ?? null) !== leftOut) setWas({ held: hold, line: tldr, leftOut });
  return on ? tldr : null;
}

/**
 * A card head's name of its thread with the switch on (amendment 1; thread-tldr.ts): `title` on a card
 * whose head draws none of its own (a thread of a task below; the list's state its rename writes to, or `true` where a press reads the card whole elsewhere), then its line (headTldrOf: its stored
 * `latest`, else the fallback; never empty while the thread has words besides its title), in body
 * text, whole (org-threads.css .org-thread-tldr; the one line: no grey latest line beside it). `drawn`:
 * the words the card draws whole besides its title, from its kind's helper (drawnOnNodeCard,
 * drawnOnPoppedCard, drawnOnChatCard; only theirs is taken, never a list of the card's own making).
 * `desc`: the description the card draws (its time): a `latest` older than it is not the line
 * (thread-reply-card-model.ts freshLatest, the folded row's own rule). `hold`: the line is drawn, or
 * not, as it was when the hold began (heldTldrOf). `line`: the line the card's own useHeadLine gave over
 * these same props, the one its replies read too (drawn as given). A head with no line keeps the line's
 * room, empty (`org-thread-tldr-slot`), so the line that comes later (the ask of a decision the node opens
 * on a thread with no `latest`: a reply written without one clears it, threads-model.ts setReply) moves no
 * box of the card (2026-12-19, thread-decision-card.spec.ts Z: box 0 went 23 px down). Off: nothing.
 */
export function CardHeadName({ t, title, ask, drawn, desc, hold = false, line, className = '', after }: HeadLineOf & { t: OrgThread; /** The key right after its title (ThreadTitle). */ after?: ReactNode; title?: true | OrgThreadsState; line?: string | null; className?: string }) {
  const on = useCardNames();
  const own = useHeadLine(t, { ...(ask ? { ask } : {}), drawn, desc: desc ?? null, hold }, line !== undefined);
  // Its ids out before the line is asked whether it says anything: a pointer-only line keeps the empty slot.
  const ids = useCardIds();
  const shown = ids((line !== undefined ? line : own) ?? '');
  if (!on) return null;
  const tldr = shown.trim() ? shown : null;
  return (
    <>
      {title && <ThreadTitle t={t} {...(title === true ? {} : { state: title })} className={`org-thread-head-name ${className}`.trim()} {...(after ? { after } : {})} />}
      {tldr
        ? <span className={`org-thread-tldr ${className}`.trim()} data-testid="org-thread-tldr">{tldr}</span>
        : lineRoom(null, className)}
    </>
  );
}

const lineRoom = (of: string | null | undefined, className = '') =>
  <span className={`org-thread-tldr is-empty ${className}`.trim()} data-testid="org-thread-tldr-slot" aria-hidden="true" data-room={of || undefined}>{of ? null : '\u00a0'}</span>;

/** The room of a head's line that is not there, empty. `of`: the line that left at his press, whose room it keeps, however many rows it took; its words are nowhere in the page. */
export function LineRoom({ of, className }: { of?: string | null; className?: string }) {
  return useCardNames() ? lineRoom(of, className) : null;
}
