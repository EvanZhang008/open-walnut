/**
 * A chat thread card's Reply (experiment threads_chat_cards): a field that stands open in the row of the card's keys,
 * left of its Acknowledge or its greyed label, as in a Request of the Threads list (useCardReply's `key`,
 * org/open-reply.tsx). It is a plain box until he uses it; then the field the panel hosting the chat gives takes its place
 * (ReplyThreadHost.replyField, chat-card-reply-row.tsx), and the plain box comes back once he leaves it empty. Words he
 * has not sent stand in it, after a reload too. After his Enter it is empty with the focus still in it; the send settling
 * later moves nothing (another field he went on to). After his answer in the field of the decision the card asks, it takes
 * what he types on with. Then his words stand
 * in the chat as a row of its own (hooks/chat-row-sends.ts), on the card too once another card stands between (saidUnder) (`sent`:
 * SentReplies, read from the stored threads, so the same after a reload and in a second window), drawn
 * between the card's words and its foot, as a conversation reads: the foot stays the card's last line.
 *
 * On a greyed card it stays live ([data-stay-live], stay-label.tsx): a greyed card stays greyed, and
 * a second Reply from it is sent as the first. `replied`: his words from this card count (repliedOn),
 * which greys the card (chat-thread-card-grey.ts) from his Enter on; the field empties at that Enter too, so the card takes
 * its final size once and keeps it through the server's accept, and has his words again when the send is refused.
 */
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { OrgThread } from '@/api/org-threads';
import type { ReplyRef } from '@/components/org/drawn-keys';
import { useAfter } from '@/hooks/useAfter';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { sentFromIn } from '@/utils/composer-caret-keep';
import { jumpTo } from '@/hooks/scroll-jump';
import { useMinuteNow } from '@/utils/minute-clock';
import { useLightCard } from '@/components/org/light-card';
import { OpenReply, fieldEmpty, openReplyWord, replyName, restOn } from '@/components/org/open-reply';
import { chatCardDraftKey } from '@/components/org/thread-box-draft';
import { draftHolds, onDraftKeys } from '@/utils/drafts';
import { Bubble } from '@/components/org/thread-bubble';
import { deliveryNote } from '@/components/org/ThreadSentWords';
import { SENDING_WORD } from '@/components/org/stay-words-sent';
import { UNDELIVERED_OWNER, cardBelow, cardRowOf, chatReplies, nextCardAtOf, pendingShown, rowOfSend, saidUnder, sentRepliesOf, type ChatCardReplyFieldProps, type ChatSaid, type PendingReply, type ReplyTarget, type SentReply } from './chat-card-reply-model';
import { boxUnread } from '@/components/org/box-reply-ref';
import { LightSaid } from '@/components/org/thread-light-words';
import { RowsAway } from './chat-card-handled';
import { repliedOn } from './chat-thread-card-grey';
import '@/styles/thread-requests.css';

/** Each thread's card rows in the chat, oldest first (cardTimesOf), given by the chat history: a card's Reply span ends at its thread's next card. */
export const ChatCardTimesContext = createContext<ReadonlyMap<string, readonly number[]> | null>(null);
/** What he said in this chat's own rows, and under which card each stands (chat-card-reply-model.ts chatSaidKept), given by the chat history. */
export const ChatOwnWordsContext = createContext<ChatSaid | null>(null);
/** The chat history's hold on following its end while he acts on a card (SessionChatHistory holdAtCard): the row opens under the card and never moves it. `stands`: his choice on a card, which has no row that closes. */
export const ChatCardHoldContext = createContext<((stands?: boolean) => () => void) | null>(null);

const ROW = '[data-testid="chat-thread-card-reply-row"]';
const NONE: ReadonlySet<string> = new Set();

/** The card's Reply: its key (for the foot), his words sent from it the chat has no row of (`sent`, above the foot) and, on the card that reads like a chat, what keeps the chat's rows of them out of it (`away`), how they stand (`standing`, in the row of the keys), whether any of them stands on the card (`wrote`) and which, by their ids (`mine`), whether its field is in use (`open`), whether his words from it count (`replied`), whether the last of them still waits for an answer (`waits`) and his Enter's time while they are on their way (`goingAt`: chat-card-fold.ts useReplyStay). */
export function useCardReply({ card, t, threads, chat, field, target, rowAt, rowId, turnAt, box, replyRefs, cardKey, partThread, above = false, chose = false, onUnfold }: {
  /** The card itself: it draws no Reply key yet as his answer leaves. */
  card: RefObject<HTMLElement | null>;
  /** The thread the card is of now (undefined: one the chat cannot read here, no Reply). */
  t: OrgThread | undefined; chat: string | undefined;
  /** The chat's threads: a Reply on a closed card is filed as a thread that follows it, and is read from there. */
  threads: readonly OrgThread[] | null | undefined;
  /** The host's Reply field (none: no Reply). */
  field: ComponentType<ChatCardReplyFieldProps> | undefined;
  target: ReplyTarget | null; rowAt: string;
  /** The row's reply id: which of the chat's rows the card is in (cardRowOf). */
  rowId?: string | undefined;
  /** When the row's turn filed this part, when later than the row (ReplyThread.turnAt). */
  turnAt?: string | undefined;
  /** The box of the thread's card this part is (null: in none). */
  box: string | null;
  /** The replies this part is, by their own ids (PartAnswer.replies). */
  replyRefs?: readonly ReplyRef[] | undefined;
  cardKey: string;
  /** The thread the part named (the card's thread may be another now, merged into it): its next card bounds the span too. */
  partThread: string;
  /** Another card stands under this one in its own row. */
  above?: boolean;
  /** The card says what he chose on its decision: that message of his is said there, never again as a reply under it. */
  chose?: boolean;
  /** Opens the card where it is folded: a jump to words of his goes to them on it. */
  onUnfold: () => void;
}) {
  const times = useContext(ChatCardTimesContext);
  const holdAtCard = useContext(ChatCardHoldContext), lighter = useLightCard();
  const nextAt = useMemo(() => nextCardAtOf(times, t ? [t.id, partThread] : [partThread], rowAt), [times, t?.id, partThread, rowAt]);
  // He is at a Reply in it (`replying`), and the presses that opened it (`presses`).
  const [replying, setReplying] = useState(false);
  const [presses, setPresses] = useState(0), focus = useRef({ answered: 0, inIt: false });
  // His Replies on their way: the field stays until each settles, so a refused one comes back with his words.
  const [held, setHeld] = useState(0);
  // The focus is in the field he sent from: it stays until he leaves it, on its way or taken.
  const [stays, setStays] = useState(false);
  const { replies, fromHere, going, went } = useSentReplies(t, threads, { at: rowAt, turnAt, box, nextAt, replies: replyRefs }, cardKey);
  const keyRef = useRef<HTMLDivElement>(null);
  // Words of his wait in it.
  const draft = target && chatCardDraftKey(target.threadId, rowAt), began = useSyncExternalStore(onDraftKeys, () => !!draft && draftHolds(draft));
  // The hold's release (holdAtCard): given back once the row is gone (shut, nothing on its way from it),
  // the next frame, so a chat still near its end follows it again.
  const release = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (replying || held) return;
    const give = release.current;
    release.current = null;
    if (give) requestAnimationFrame(give);
  }, [replying, held]);
  // A card that leaves with its row open (the row's window moved on, the thread closed) gives the hold back too.
  useEffect(() => () => { const give = release.current; release.current = null; give?.(); }, []);
  // Left empty: the plain box again, with the focus on it after Escape. Never with a voice on its way into it, after a send as before one.
  const onClose = useLeanCallback((rest: boolean) => {
    const shut = () => { setReplying(false); setStays(false); };
    if (!rest) { shut(); return; }
    flushSync(shut);
    restOn(keyRef.current);
  }, []);
  // He answered the card's decision in its own field, which greys with it: what he types on with is this row's. He had gone elsewhere: it goes.
  useLayoutEffect(() => {
    if (!chose || !sentFromIn(card.current)) return undefined;
    setStays(true);
    const frame = requestAnimationFrame(() => { const row = card.current?.querySelector(ROW); if (!row || (!row.contains(document.activeElement) && fieldEmpty(row))) setStays(false); });
    return () => cancelAnimationFrame(frame);
  }, [chose]);
  // The focus stays where he wrote; a settle moves nothing.
  const onSending = useLeanCallback((inIt: boolean) => { setHeld((n) => n + 1); setReplying(false); setStays(inIt); }, []);
  const onStays = useLeanCallback((inIt: boolean) => setStays(inIt), []);
  const onSettled = useLeanCallback((ok: boolean) => { setHeld((n) => Math.max(0, n - 1)); if (!ok) setReplying(true); }, []);
  // The chat stops following its end before the row grows the card, so the card stays where he pressed;
  // a row the chat's bottom would cut off comes into view by the smallest move (jumpTo, block nearest).
  const goOn = useLeanCallback(() => {
    if (!release.current) release.current = holdAtCard?.() ?? null;
    setReplying(true);
  }, [holdAtCard]);
  const inSight = useLeanCallback(() => {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const row = card.current?.querySelector(ROW);
      if (row) jumpTo(row, { block: 'nearest' });
    }));
  }, []);
  // `drag`: something dragged over it, which may only pass: it opens, with no focus, and the chat stays.
  const onOpen = useLeanCallback((drag?: boolean) => {
    goOn();
    if (drag) return;
    setPresses((n) => n + 1);
    inSight();
  }, [goOn, inSight]);
  // Drawn before the letter lands in it; `later`: the words are in it already, told as React draws.
  const onReopen = useLeanCallback((later?: boolean) => { if (later) goOn(); else flushSync(goOn); inSight(); }, [goOn, inSight]);
  // Those under the card before he chose stay there; what he chose is no reply under it.
  const beforeChoice = useRef<ReadonlySet<string>>(new Set());
  if (!chose) beforeChoice.current = new Set(replies.map((r) => r.m.id));
  const picked = useRef(new Set<string>());
  // No Reply here: none of his words drawn, and none grey the card (it greys only where they show).
  if (!t || !chat || !field || !target) return { key: null, sent: null, away: null, standing: null, open: false, writes: false, wrote: false, mine: NONE, replied: false, waits: false, goingAt: null };
  // The option he took back (pick-undo.tsx) is none under it either: as his own row it came in under his press, and the chat drawn anew has none.
  const listed = replies.filter((r) => !(lighter && r.m.delivery?.withdrawn && picked.current.has(r.m.id)));
  const last = listed[listed.length - 1];
  const drawn = chose ? listed.filter((r) => fromHere.has(r.m.id) || beforeChoice.current.has(r.m.id)) : listed;
  if (chose) for (const r of replies) if (!drawn.includes(r)) picked.current.add(r.m.id);
  const sent = lighter ? <MineUnder t={t} replies={drawn} going={going} /> : <SentReplies t={t} replies={drawn} going={going} row={cardRowOf(rowId, rowAt)} above={above} />;
  // Folded or not: nothing comes into the chat under his eyes as the card folds.
  const away = lighter && (drawn.length > 0 || going) ? <MineAway replies={drawn} going={going} card={card} onOpen={onUnfold} /> : null;
  const Field = field;
  // After his answer his words name a message, the thread's summary where it has no other: with none named the server could take them for the answer to a question asked since.
  const files = chose && !target.box && !t.closed ? { ...target, box: boxUnread('description') } : target;
  const open = replying || began || held > 0 || stays;
  if (!open) focus.current.inIt = false;
  const key = (
    <OpenReply rowRef={keyRef} testId="chat-thread-card-reply" className="chat-thread-card-reply-key" name={replyName(t.title)} word={openReplyWord(t.owner, chat)} onOpen={onOpen} onLeave={() => onClose(false)}>
      {open && <Field t={t} chat={chat} target={files} rowAt={rowAt} cardKey={cardKey} open={replying} stays={stays} opened={presses} focus={focus} onClose={onClose} onReopen={onReopen} onSending={onSending} onStays={onStays} onSettled={onSettled} />}
    </OpenReply>
  );
  // Greyed from his Enter (going), never only once the server answered (chat-thread-card-grey.ts repliedOn).
  return { key, sent, away, standing: standingWords(drawn, going), open, writes: replying || began || held > 0, wrote: !!going || drawn.length > 0, mine: drawn.length ? new Set(drawn.map((r) => r.m.id)) : NONE, replied: repliedOn(listed, going, went), waits: !!going || !!last?.waits || !!last?.undelivered, goingAt: going?.at ?? null };
}

/** His words sent from the card `cardKey`, read from the stored threads, and the one on its way until they hold it. */
function useSentReplies(t: OrgThread | undefined, threads: readonly OrgThread[] | null | undefined, row: { at: string; turnAt: string | undefined; box: string | null; nextAt: string | undefined; replies: readonly ReplyRef[] | undefined }, cardKey: string): { replies: SentReply[]; fromHere: ReadonlySet<string>; going: PendingReply | null; went: boolean } {
  const sends = useSyncExternalStore(chatReplies.subscribe, chatReplies.all);
  const { at, turnAt, box, nextAt, replies: named } = row;
  const replies = useMemo(() => (t ? sentRepliesOf(t, { at, turnAt, box, nextAt, replies: named }, cardKey, sends, threads ?? undefined) : []), [t, threads, at, turnAt, box, nextAt, named, cardKey, sends]);
  const fromHere = useMemo(() => new Set(replies.filter((r) => (sends.get(r.m.id) ?? (r.m.key ? sends.get(r.m.key) : undefined)) === cardKey).map((r) => r.m.id)), [replies, sends, cardKey]);
  // His words on their way from this card, until the stored thread holds them (chatReplies.sending).
  const p = useSyncExternalStore(chatReplies.subscribe, () => chatReplies.pendingAll().get(cardKey));
  // A Reply that went with nothing to match it by (chatReplies.went): the card keeps the grey his Enter gave it.
  const went = useSyncExternalStore(chatReplies.subscribe, () => chatReplies.wentAll().has(cardKey));
  return { replies, fromHere, going: pendingShown(p, replies) ? p : null, went };
}

/**
 * His words sent from this card, in the list's own bubble. They are a row of the chat too (chat-row-sends.ts), so the card
 * repeats none that stands right under it (chat-card-reply-model.ts saidUnder): it draws those with another card between, from
 * his Enter on, those the chat has no row of (sent into another session), and those that never got there (undelivered, with why).
 * `row`: the chat's row the card is in; `above`: another card stands under it in that row.
 */
function SentReplies({ t, replies, going, row, above }: { t: OrgThread; replies: readonly SentReply[]; going: PendingReply | null; row: string; above: boolean }) {
  const chat = useContext(ChatOwnWordsContext);
  const near = (threads: readonly (string | undefined)[], text: string, at: string) => !above && saidUnder(chat, row, threads, text, at);
  const out = replies.filter((r) => r.undelivered || !near([t.id, r.t.id, r.m.mergedFrom], r.m.text, r.m.at));
  // Its row comes as the chat's last, so under the newest card nothing is said until the chat has drawn it. A chat that shows an
  // older session of the task draws none: his words are never nowhere (2026-12-13).
  const alone = !!going?.text.trim() && !near([t.id], going.text, going.at) && (above || cardBelow(chat, row) || !!going.left);
  const last = replies[replies.length - 1];
  const lost = !going && last?.undelivered ? last : null;
  if (!out.length && !alone) return null;
  return (
    <div className="chat-thread-card-sent" data-testid="chat-thread-card-sent">
      {out.map((r) => <Bubble key={r.m.id} m={r.m} t={r.t} onShow={null} />)}
      {alone && <Bubble m={{ id: 'going', at: going!.at, text: going!.text, via: 'follow-up' }} t={t} onShow={null} />}
      {/* Its way ended for good: said as the Threads list says it (ThreadSentWords). */}
      {lost && <p className="org-thread-entry-by chat-thread-card-waits" data-testid="chat-thread-card-undelivered">{deliveryNote(lost.m, UNDELIVERED_OWNER)}</p>}
    </div>
  );
}

/**
 * The same on the card that reads like a chat (threads_light_card): every one of them, each in his bubble under the answer, in
 * the order of the thread's page. The card is their place, so the chat's own rows of them are not drawn beside it (MineAway).
 */
function MineUnder({ t, replies, going }: { t: OrgThread; replies: readonly SentReply[]; going: PendingReply | null }) {
  const now = useMinuteNow();
  const last = replies[replies.length - 1], lost = !going && last?.undelivered ? last : null;
  const text = going?.text.trim() ? going : null;
  if (!replies.length && !text) return null;
  return (
    <div className="chat-lighter-sent" data-testid="chat-thread-card-sent">
      {replies.map((r) => <LightSaid key={r.m.id} m={r.m} t={r.t} now={now} onShow={null} short={false} />)}
      {text && <LightSaid m={{ id: 'going', at: text.at, text: text.text, via: 'follow-up' }} t={t} now={now} onShow={null} short={false} />}
      {lost && <p className="org-thread-entry-by chat-thread-card-waits" data-testid="chat-thread-card-undelivered">{deliveryNote(lost.m, UNDELIVERED_OWNER)}</p>}
    </div>
  );
}

/** A send queued this long has its row in the chat too, with Edit and Delete: most are taken at once, and a row that came and went would only jump. */
const QUEUED_AFTER_MS = 2_000;
/** The chat's rows of `replies`, out of it while the card stands, folded or not: each by its send's id, and none that has keys of its own or never got there. */
function MineAway({ replies, going, card, onOpen }: { replies: readonly SentReply[]; going: PendingReply | null; card: RefObject<HTMLElement | null>; onOpen: () => void }) {
  const chat = useContext(ChatOwnWordsContext);
  const all = [...replies.filter((r) => !r.undelivered).map((r) => ({ m: r.m.id, o: rowOfSend(chat, r.m.key, r.m.text) })), ...(going ? [{ m: 'going', o: rowOfSend(chat, going.id, going.text) ?? rowOfSend(chat, going.row, going.text) }] : [])];
  const queued = useAfter(QUEUED_AFTER_MS, all.some((x) => x.o?.keys === 'received'));
  return <RowsAway said card={card} onOpen={onOpen} rows={all.flatMap(({ m, o }) => (o && o.keys !== 'failed' && !(queued && o.keys) ? [{ row: o.row, m }] : []))} />;
}

/**
 * That his words sent from this card are on their way, in the row of its keys where its status stood, over it, so his Enter and the
 * server's take of them leave the card as tall as it was. Taken, they have no word on whether they are answered (the card's status says
 * WIP), only a mark with nothing to see that the server has them. Null with none, and for one that never got there (SentReplies says it).
 */
function standingWords(replies: readonly SentReply[], going: PendingReply | null): ReactNode {
  const last = replies[replies.length - 1];
  if (going && !going.id) return <span className="org-thread-entry-by chat-thread-card-waits" data-testid="chat-thread-card-sending">{SENDING_WORD}</span>;
  if (!going && (!last || last.undelivered)) return null;
  return <span hidden data-testid={going || last!.waits ? 'chat-thread-card-waits' : 'chat-thread-card-answered'} />;
}
