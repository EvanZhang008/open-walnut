/**
 * The user's Reply on ANY conversation of a boxed card, whatever its status (threads_box_input): every
 * conversation takes a reply at any time, an acknowledged one too.
 *
 * Every box's foot has a quiet Reply key (answer, waiting, update, first post, decision, combined; behind
 * Earlier; greyed in its stay), the one drawn by useBoxReply for every card kind. Its press opens a field
 * under that box, focused, and nothing above it moves. The words go as a Follow up of that box by the path that exists
 * (core/org/thread-box-follow-up.ts): they name it, read only it, and never answer or close an open decision. What they name
 * is one rule for this page and the chat's cards (box-reply-ref.ts), on a closed card too.
 *
 * A decision that waits on him has none: his own answer is the last of its options (thread-card-answer.tsx
 * DecisionChoices). Once he answered it, its box has one as any other message.
 *
 * The card's own field stands at the end of a card that asks nothing all the while, open Replies or not, so the
 * whole thread can always be replied to. A Reply that was opened, emptied and scrolled past must not take it away, or the
 * card would seem to have none.
 *
 * The words are kept under the box's own key until sent, and a card drawn again with words there shows
 * the field again; the decision gone meanwhile, they come into the card's own field (useDecisionWordsBack).
 * Words he began on a card the AI merged into this one, or on a message this box has now, are drawn here too, in the
 * field of their own key (thread-box-draft.ts messageOf): in this one while it holds nothing, else in one under it.
 * They go to the message he wrote them on, and read only what he had before him there.
 * Escape or a second press closes an empty field. Sent, the words stay greyed in the field's place (threads_keys_below) and the
 * field stays under them, unseen, with the focus in it (else the next words typed would be lost; utils/composer-caret-keep.ts):
 * whatever comes into it, by any keyboard, voice or paste, shows it again, the same box. It closes as he leaves it. Under a decision
 * he has just answered in its own field, which greys with it, it stands the same way (`ready`): his next words are a reply there.
 * At the foot of a Request the field stands open in the place of its key (open-reply.tsx), beside its Acknowledge, before a send and after it: his
 * words come in over it as a message, and it stays under his hand.
 * Guard: tests/web/thread-box-reply.test.ts (every status and every kind of box has the key).
 */
import { useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { Task } from '@open-walnut/core';
import type { ImageAttachment } from '@/api/chat';
import { LeavesOpen } from './held-press';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { clearDraft, draftHolds, onDraftKeys, shownDraft, subscribeDraft, writeDraft } from '@/utils/drafts';
import { jumpTo } from '@/hooks/scroll-jump';
import { typingOutside } from '@/utils/focus-unless-typing';
import { STAY_LIVE } from '@/utils/stay-live';
import { answeredAskOf, asksIn, boxReplyRef, readsNone } from './box-reply-ref';
import { CardFieldSlotContext } from './card-field-slot';
import { GONE_LINE, answersLine, decisionOf, firstWords } from './card-field-target';
import { askedNow, keptQuestionOf } from './kept-question';
import { isLocalWords } from './thread-drawn-now';
import { FieldNote } from './thread-sending';
import { useSentWhole } from './sent-whole';
import { Pictures } from '@/components/common/PictureStrip';
import { boxReplyDraftKey, askedDrafts, broughtTo, cardDraftKey, draftIn, endsIn, goneWords, isStanding, leftReplies, onLeftWords, repliesIn, strayWords } from './thread-box-draft';
import { useKeysBelow } from './keys-below';
import { seated, useReadySeat } from './light-ready-seat';
import { useLightCard } from './light-card';
import { reactionsOf } from '@/components/sessions/message-reactions';
import { MESSAGE_KEYS } from './message-keys';
import { OpenReply, fieldEmpty, fieldIn, openReplyWord, replyName, restOn, useLeftEmpty, useWholeInSight } from './open-reply';
import { useHeldState } from '@/hooks/held-state';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useAnsweredStands } from './card-foot-field';
import { fieldStays, keepField, replyStays, sentFrom, type FieldStays, type SentFrom } from './foot-sent';
import { sendPick } from './last-pick';
import type { Unpick } from './pick-undo';
import { filedAs, saidInPlace, sentNow, settle, type SentInPlace } from './sent-in-place';
import { FollowUp } from './thread-card-answer';
import { boxRefOf, replyBoxOf, type CardBox, type CardBoxes } from './thread-card-boxes-model';
import type { ThreadBox } from './thread-follow-up-send';
import type { PressRef } from '../../../../src/core/org/box-ref';
import type { CardLeave } from './useLeaveCard';
import { asBegun, asksOf, begunWith, forgetBegun, hadTo, moveBegun, noteBegun, type AsBegun } from './words-begun';

type Box = CardBox<OrgThreadMessage>;

/** How a card sends his words from one of its boxes, and the node whose card it is. None: nothing can take them. */
export interface BoxReplyTo {
  owner: Task | undefined;
  send: (b: Box, text: string, images?: ImageAttachment[], /** The question they are for, by its id, asked no more: a reply as any other, and no word on another question. */ ask?: string) => Promise<boolean>;
  /** Another option of a decision he made, sent to that decision's own box (decided-parts.tsx): the card stays as it is. */
  pick: (at: ThreadBox, label: string, stands: string | undefined) => Promise<boolean>;
  /** His pick taken back (pick-undo.tsx). */
  unpick?: Unpick | undefined;
  /** His answer to a question the thread keeps open, named by itself (KeptAnswer.tsx). */
  answer: (box: ThreadBox, text: string, images?: ImageAttachment[], /** That question by its id, and the option he pressed: what the server goes by. `box` is where it stands, for one with no id. */ press?: PressRef) => Promise<boolean>;
  /** The words sent from a Reply that a box of the card says now (sent-in-place.ts). Left out: boxes drawn apart, each message its own item, so filed words are said there. */
  said?: ReadonlySet<SentInPlace>;
  /** The words stay where he wrote them for as long as the box is drawn, also once an item of their own says them (the Time view: "see below" left a blank the field's height). */
  stays?: true;
  /** What stands sent on the card in a place that goes on saying it (sent-in-place.ts standingOf), so no box of it says those words again. */
  standing?: readonly SentInPlace[];
  /** Told as what he sent stands in the box, and as it no longer does: a list that draws his words as an item of their own (the Time view). */
  stood?: (s: SentInPlace, on: boolean) => void;
  /** The Request what he sends is a message of, where its Reply is one answer's own (thread-light-answer.tsx): his words stand under that answer. */
  request?: string;
  /** A class of its key beside the family's (buttons.css). */
  keyClass?: string;
  /** What opens the words he sent, in front of them: who said them, and when. */
  lead?: (s: SentInPlace) => ReactNode;
}

/** His words from box `b`, through the card's one leave path; `send` gets what they name. */
export function replyFromBox(leave: CardLeave, t: OrgThread, b: Box & AsBegun, text: string, send: (box?: ThreadBox) => Promise<boolean>): Promise<boolean> {
  const ref = boxReplyRef(t, b);
  return ref
    ? leave.boxWords({ re: ref.re, ...(ref.replies ? { replies: ref.replies } : {}), ...(ref.reply ? { reply: ref.reply } : {}), ...(ref.drewTo ? { drewTo: ref.drewTo } : {}), seen: readsNone(ref) || (ref.at === undefined && !ref.replies?.length) ? null : b.ack, key: b.key }, text, () => send(ref))
    : leave.words('follow-up', text, () => send());
}

/** Every way his words go from a box of the card `t`; `post` sends them, with what they name. */
export const sendsFrom = (leave: CardLeave, t: OrgThread, post: (text: string, images?: ImageAttachment[], box?: ThreadBox, press?: PressRef) => Promise<boolean>): Pick<BoxReplyTo, 'send' | 'pick' | 'unpick' | 'answer'> => ({
  unpick: leave.unpick,
  send: (b, text, images, ask) => replyFromBox(leave, t, b, text, (box) => post(text, images, box, ask ? { ask } : undefined)),
  pick: (at, label, stands) => sendPick(`${t.id}\n${at.re}\n${at.replies?.join(' ') ?? ''}`, label, stands, () => post(label, undefined, { ...at, drewTo: hadTo(t) })),
  answer: (box, text, images, press) => {
    // The page draws what the send names: the question by its name, and how far the card went for him.
    const drewTo = box.drewTo ?? hadTo(t);
    return leave.boxWords({ re: box.re, ...(box.replies ? { replies: box.replies } : {}), ...(drewTo ? { drewTo } : {}), answers: true, seen: null }, text, () => (press ? post(text, images, undefined, { ...press, ...(drewTo ? { drewTo } : {}) }) : post(text, images, { ...box, drewTo })));
  },
});

/** Words, a picture or a file in the field of `root`, or a voice on its way into it. */
const fieldHolds = (root: Element | null) => !!root && !fieldEmpty(root);
/** The focus into `field`, brought into view (`brings`) the way every jump of a Threads list is (the list's keepers told first). */
const goTo = (field: HTMLTextAreaElement | null, brings = true) => { if (!field) return; field.focus({ preventScroll: true }); if (brings) jumpTo(field, { block: 'nearest' }); };

/** In the place of words he sent, once a message of the card says them. */
const SENT_BELOW = 'Sent, see below';
/** The same at a card's end (WordsAtEnd): the message stands over the field. */
export const SENT_ABOVE = 'Sent, see above';

/** The decision he answered left the card while his words waited in its Reply: into the card's own field, when that is empty. */
export function useDecisionWordsBack(threadId: string, decision: { key: string } | null): void {
  const last = useRef(decision?.key ?? 'decision');
  if (decision) last.current = decision.key;
  // One he answered stands on the card yet: its words are where he wrote them, till the stay that holds it is over.
  const open = !!decision, stands = useAnsweredStands(threadId);
  useEffect(() => {
    if (open || stands) return;
    const from = boxReplyDraftKey(threadId, last.current), to = cardDraftKey(threadId), words = shownDraft(from);
    if (!words.trim() || shownDraft(to).trim()) return;
    moveBegun(from, to);
    writeDraft(to, words);
    clearDraft(from);
  }, [threadId, open, stands]);
}

/** What he sent, in its field's place; `there`: that a message of the card says it. `lead`: what opens it, an emoji on it too; `mark`: that emoji alone, on its corner. */
export function SentStands({ s, there, height, taller, lead, mark }: { lead?: ReactNode; mark?: ReactNode; s: SentInPlace; there: string | null; height: number | undefined; taller: () => void }) {
  const whole = useSentWhole(there ? null : s, '.org-thread-box-sent-words', taller);
  return <div ref={whole.ref} className="org-thread-box-sent" data-testid="org-thread-box-reply-sent" data-said={there ? 'below' : undefined} {...whole.attrs} style={height === undefined ? undefined : { height }}><div className="org-thread-box-sent-words">{!there && lead}{there ?? s.words}</div>{!there && mark}{whole.key}{!there && s.images && <Pictures images={s.images} />}</div>;
}

/** `to`, with each send the answer to the question of `box`, whose id is `ask`. */
function answering(to: BoxReplyTo, box: ThreadBox, ask: string | undefined): BoxReplyTo {
  return { ...to, send: (at: Box & AsBegun, text, images) => to.answer({ ...box, ...(at.drewTo ? { drewTo: at.drewTo } : {}) }, text, images, ask ? { ask } : undefined) };
}

/** One more field under a box: words he began elsewhere, while the box's own field has some. `gone`: for a question no longer asked, which is said under it, and keeps its room once they went; `waits`: for one that waits still and this card does not draw, which they answer. */
export function MoreReply({ t, b, to, run, draft, gone, waits, over }: { t: OrgThread; b: Box; to: BoxReplyTo; run: readonly Box[]; draft: string; gone?: boolean; waits?: OrgThread | undefined; /** useBoxReply. */ over?: (() => readonly string[]) | undefined }) {
  const kept = waits && keptQuestionOf(waits), box = kept?.box, ask = kept?.id;
  // By that question's own name, as from its own field (KeptAnswer.tsx): the one the card draws waits on.
  const door = useMemo(() => (box ? answering(to, box, ask) : to), [to, box, ask]);
  return <>{useBoxReply(t, b, door, run, undefined, draft, over).field}{gone && <FieldNote note={{ text: waits ? answersLine(waits.ask ?? '') : GONE_LINE, ...(draftHolds(draft) ? {} : { hidden: true }) }} failure={null} />}</>;
}

/**
 * At the end of a card, or of the one item of a thread that stands for it: words of his with no message here they are for, each in
 * a field of its own key, for as long as the card is drawn, so his caret and his pictures stay with them. Those he began on a
 * thread merged into this one (endsIn; `boxes`: the card's, none where it draws only a part of them), and those for a
 * question the thread asks no more (goneWords), with that said (2026-12-26: they stood in the next question's field, and went
 * as its answer), those for a question it asks that its field does not show (strayWords), and those he left in the Reply of a decision he answered, which stands no more (leftReplies). They go as a reply to the newest message, never an answer, and read nothing.
 */
export function WordsAtEnd({ t, asks, one = false, boxes, to }: { t: OrgThread; /** The thread asks him something here now. */ asks: boolean; /** This card draws one question, whatever else waits (the bounded card above a chat): words for another one stand here too. */ one?: boolean; boxes: CardBoxes<OrgThreadMessage> | null; to: BoxReplyTo | null }) {
  const all = boxes && [...(boxes.decision ? [boxes.decision] : []), ...boxes.open, ...boxes.earlier];
  const waiting = useMemo(() => askedNow(t, asks), [t, asks]), drawnHere = one && asks ? 1 : waiting.length;
  const asked = useMemo(() => waiting.slice(0, drawnHere).map(decisionOf), [waiting, drawnHere]);
  const waitsFor = (key: string, stray = false) => waiting.slice(stray ? 0 : drawnHere).find((x) => askedDrafts(t.id, [decisionOf(x)]).has(key));
  const now = () => ({ brought: all ? endsIn(t, all) : [], gone: goneWords(t.id, asked).filter((k) => !isStanding(k)), left: leftReplies(t.id), stray: strayWords(t.id, asked).filter((k) => !isStanding(k)) });
  useSyncExternalStore(onLeftWords, () => { const { brought, gone, left, stray } = now(); return [...brought, ...gone, ...left, ...stray].join('\n'); });
  // One he sent or emptied keeps its place, till the question it is for is asked again.
  const { brought, gone, left, stray } = now(), drawn = useRef<{ key: string; gone: boolean; left?: true; stray?: true }[]>([]), open = askedDrafts(t.id, asked);
  drawn.current = [
    ...drawn.current.filter((d) => (d.left || d.stray ? !isStanding(d.key) : d.gone ? !open.has(d.key) && !isStanding(d.key) : !!all && broughtTo(t, d.key) && !draftIn(t, all, d.key))),
    ...[...brought.map((key) => ({ key, gone: false })), ...gone.map((key) => ({ key, gone: true })), ...left.map((key) => ({ key, gone: false, left: true as const })), ...stray.map((key) => ({ key, gone: true, stray: true as const }))].filter((d) => !drawn.current.some((x) => x.key === d.key)),
  ];
  const near = boxes && replyBoxOf(boxes), last = t.messages.filter((m) => !isLocalWords(m)).at(-1);
  const b: Box = { key: '', ackId: near ? boxRefOf(near, t.messages).re : last?.id ?? 'description', kind: 'update', messages: [], text: t.title, at: '', ack: null };
  return to && drawn.current.length > 0 && <div className="org-thread-words-left">{drawn.current.map((d) => <MoreReply key={d.key} t={t} b={b} to={to} run={[b]} draft={d.key} gone={d.gone} waits={d.gone ? waitsFor(d.key, d.stray) : undefined} />)}</div>;
}

/** Box `b`'s Reply: its key, for the box's foot, and its field, under that foot while open. Neither with nothing to take the words, nor on new words alone of a box held above (`part`: that box has them).
 * `run`: the boxes this one Reply stands for (a Request's). `request`: that Request, whose card draws all he sent from here (`sent`) as messages of his in it.
 * `only`: that draft alone, one more field. `over`: what stands right over the Request's field now, by its names (request-stands.ts writtenOver).
 * `asked`: the question he answered that a Request's field stands at now, by the id of the message that asked it: his words there are on that one. */
export function useBoxReply(t: OrgThread, b: Box & Pick<AsBegun, 'onAsk'>, to: BoxReplyTo | null | undefined, run: readonly Box[] = [b], request?: string, only?: string, over?: () => readonly string[], asked?: () => string | undefined): { key: ReactNode; field: ReactNode; stands?: readonly OrgThreadMessage[]; sent: readonly SentInPlace[]; /** Words of his stand in its field, sent or not. */ /** His caret stood in another field that went: it is in this one. */ goesOn?: () => void; keeps?: boolean; /** Words of his not sent stand in it. */ writes?: boolean; /** Its field is drawn in the place of its key (a Request's). */ open?: boolean; /** That one stands ready for his next words, and he has typed none of them. */ unseen?: boolean; /** Its field stands under the box unseen, for his next words after a send `from` another field of it, till he leaves it. */ standReady?: (from: HTMLTextAreaElement | null) => void } {
  const own = boxReplyDraftKey(t.id, b.key);
  // Drawn anew once words are saved here after it was drawn: the last ones typed on a card as it was merged away.
  useSyncExternalStore(onDraftKeys, () => (only ? String(draftHolds(only)) : repliesIn(t, run).join('\n')));
  const waiting = only ? [only] : repliesIn(t, run);
  const here = (k: string) => k === own || waiting.includes(k) || !!draftIn(t, run, k);
  // A send on its way owns what his words were begun over until it settles (the composer empties as it sends).
  const onWay = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  // The draft this field shows: the one it was opened with for as long as it is open, then the first that waits here.
  const [draft, setDraft] = useState(waiting[0] ?? own);
  const [open, setOpen] = useState(() => draftHolds(draft));
  // Those with a field of their own under it: each keeps it while its message is here, sent or emptied too, so nothing under it moves.
  const more = useRef<string[]>([]);
  more.current = more.current.filter(here);
  const next = open && here(draft) ? draft : waiting.find((k) => !more.current.includes(k)) ?? own;
  // Under a newer message its words have another name; the field he is in stays open, with his caret.
  if (next !== draft) { setDraft(next); setOpen(draftHolds(next) || (open && !!root.current?.contains(document.activeElement))); }
  // Words that came into it from the field it took the place of (stay-said.tsx).
  else if (only && !open && !onWay.current && draftHolds(only)) setOpen(true);
  for (const k of waiting) if (k !== next && !more.current.includes(k)) more.current.push(k);
  // Words of another card, or of another message than this box is named by: they go to that one.
  const wrote = draft === own ? null : draftIn(t, run, draft);
  // That box as it is where its send names that message; else the message alone, which reads nothing.
  const at = !wrote || (only && to?.request !== undefined) ? b : boxRefOf(wrote.box, t.messages).re === wrote.m ? wrote.box : { ...wrote.box, ackId: wrote.m, ack: null };
  // The question this field stands at, where he answered it; what his words are typed on as he sends them: that one, else the one they were begun on.
  const standsAt = () => (request !== undefined ? asked?.() : at === b && (!only || to?.request !== undefined) ? b.onAsk : undefined);
  // What it stood at as he got into it, and every question there was then: its, for as long as his caret is in it. One that comes meanwhile is none
  // he went to the field for, so his words name none of it and leave it open.
  const entered = useRef<{ on: string | undefined; asks: ReadonlySet<string> } | null>(null), asksNow = () => asksIn(t).flatMap((r) => (r.id ? [r.id] : []));
  const standsHere = () => { const was = entered.current, now = standsAt(); return was ? was.on ?? (now && was.asks.has(now) ? now : undefined) : now; };
  const leftOpen = (about?: string) => { const was = entered.current; return [...(leavesOpen?.(t, about) ?? []), ...(was ? asksNow().filter((x) => !was.asks.has(x)) : [])]; };
  const his = {
    onPointerDownCapture: () => { if (!root.current?.contains(document.activeElement)) entered.current = null; },
    gotIn: () => { entered.current ??= { on: standsAt(), asks: new Set(asksNow()) }; },
    // The field itself may go and come as the card is drawn, his caret with it: only his going to something else ends it.
    gotOut: (to: EventTarget | null) => { if (to instanceof Node && !root.current?.contains(to)) entered.current = null; },
  };
  const typedOn = (): Box & AsBegun => { const was = asBegun(draft, at, !!wrote), onAsk = begunWith(draft)?.on ?? standsHere() ?? (request === undefined && at === b && (!only || to?.request !== undefined) ? answeredAskOf(t, was) : undefined); return { ...was, ...(onAsk ? { onAsk } : {}) }; };
  // Each press that opens it puts the focus in it, once it is drawn; a card drawn with words kept takes no focus.
  const [presses, setPresses] = useState(0);
  const [, taller] = useReducer((n: number) => n + 1, 0);
  const keyRef = useRef<HTMLElement>(null);
  const slot = useContext(CardFieldSlotContext), leavesOpen = useContext(LeavesOpen);
  // threads_keys_below: what he sent stays greyed where he wrote it, at the field's height, so nothing under it moves
  // (the sent words only turn grey; closing the field at once would shift the card).
  const below = useKeysBelow();
  const [sent, sentRef, setSent] = useHeldState<SentInPlace | null>(null);
  const asMessage = request !== undefined;
  // The one in the field's room as drawn last: a send that settles late asks it, never the one of its own render.
  const sentNowRef = useRef<SentInPlace | null>(null);
  useLayoutEffect(() => { sentNowRef.current = sent; }, [sent]);
  // The focus is in the field under his sent words (`stays`): he may type on. Once he left it, and they are taken, it closes.
  const [stays, setStays] = useState(false);
  const [ready, setReady] = useState(false), readyFrom = useRef<SentFrom | null>(null);
  // No row of the lighter card is pinned: its field would go down by what he sent as that comes in over it.
  const light = useLightCard();
  // There the field that stands ready is in sight, in the line under his answer (light-ready-seat.ts), so it stays as he leaves it empty.
  const unready = () => { if (!light) setReady(false); };
  useReadySeat(root, light && ready && !open && request === undefined);
  const standReady = useLeanCallback((from: HTMLTextAreaElement | null) => { readyFrom.current = sentFrom(from); setReady(!!from); }, []);
  // What he sent from here before the one in the field's room, in order: it stands here for as long as he is on the card, a message in a Request, else in a line over the field.
  const [before, setBefore] = useState<readonly SentInPlace[]>([]);
  // The field is free for typing again: what stood in its room joins those before it. On an answered decision it must not be dropped in favor of
  // its own message: a card held by a press does not draw that message, so only the last words sent would show. One a box of its own says is left to it.
  // Each keeps its place in the order: the server may take the first only after the next went, which then holds the room.
  const leaves = (s: SentInPlace | null) => { if (sentRef.current === s) setSent(null); };
  // His sentence comes in over the field he types in: the field stays where it is, the list goes up (foot-sent.ts).
  const [place, setPlace] = useState<FieldStays | null>(null);
  useLayoutEffect(() => {
    if (!place) return;
    keepField(place);
    // Held lower by a message he has not read at the list's top: never under a pinned row, nor off the list's end.
    const field = typingOutside(root.current) ? null : fieldIn(root.current);
    if (field) jumpTo(field, { block: 'nearest' });
  }, [place]);
  const makeRoom = (s = sent) => {
    // The field may have closed since (the server took the words): his sentence has its room then, and it comes back there.
    if (s && s === sentNowRef.current) setPlace(replyStays(keyRef.current?.closest('[data-testid="org-thread-entry"]')));
    leaves(s);
    if (s) setBefore((all) => (all.includes(s) ? all : [...all, s]).filter((x) => asMessage || !saidBelow(x)));
  };
  // The card is told what stands here, and says whether a box of its own says the words now (sent-in-place.ts).
  const saidBelow = (s: SentInPlace) => !to?.stays && (to?.said ? to.said.has(s) : t.messages.some((m) => filedAs(s, m)));
  const stood = useLeanCallback((s: SentInPlace, on: boolean) => { slot?.sent(s, on); to?.stood?.(s, on); }, []);
  useLayoutEffect(() => {
    const all = sent ? [...before, sent] : before;
    if (!all.length) return undefined;
    for (const s of all) stood(s, true);
    return () => { for (const s of all) stood(s, false); };
  }, [slot, sent, before, stood]);
  // The page took his caret to it (goesOn): no press of his, so what he reads stays where it is till his first letter there brings it in sight.
  const taken = useRef(false);
  useEffect(() => { if (presses) goTo(fieldIn(root.current), !taken.current); }, [presses]);
  // He sent from it and has written nothing since, whether or not his words stand over it (threads_keys_below).
  const went = useRef(false);
  // Closed in the step he leaves it, before any press: a click on Reply takes the focus out first, and a close that came after it lost
  // his press (2026-12-26, Time by conversation: his second Reply opened no field).
  const left = useLeftEmpty(root, () => { if (!onWay.current) { setOpen(false); unready(); } });
  useWholeInSight(root, asMessage && open);
  useLayoutEffect(() => { if (!asMessage && !stays && (sent || went.current) && !onWay.current && !fieldHolds(root.current)) setOpen(false); }, [sent, stays]);
  // Ready, and the focus never came into it: he had gone elsewhere already.
  useEffect(() => {
    if (!ready) return undefined;
    const frame = requestAnimationFrame(() => { if (!root.current || (!root.current.contains(document.activeElement) && fieldEmpty(root.current))) unready(); });
    return () => cancelAnimationFrame(frame);
  });
  // Words written into this field elsewhere (another window) are in sight at once.
  useEffect(() => subscribeDraft(draft, (words) => { if (words.trim()) setOpen(true); }), [draft]);
  const name = firstWords(b.messages[0]?.text ?? b.text ?? ''), word = openReplyWord(t.owner, to?.owner?.id);
  if (!to || b.part) return { key: null, field: null, sent: before };
  // Words or a picture in it: kept, never closed away.
  const holds = () => fieldHolds(root.current);
  // One whose words are on their way stays drawn behind them, for them if they do not go.
  const close = () => {
    if (asMessage) { if (!onWay.current) flushSync(() => { setOpen(false); setReady(false); }); restOn(keyRef.current); return; }
    if (!onWay.current) setOpen(false);
    keyRef.current?.focus({ preventScroll: true });
  };
  const press = (drag?: boolean) => {
    // Something dragged over it opens it alone: the focus comes with what he drops.
    if (drag) { if (!open) setOpen(true); return; }
    // Opened by him: no field left empty by a send, which closes.
    his.onPointerDownCapture();
    went.current = taken.current = false;
    // While his words are on their way they stand over the field: he wants to write more, so it is his again.
    if (open && sent) { makeRoom(); setPresses((n) => n + 1); return; }
    if (open) { if (holds()) goTo(fieldIn(root.current)); else close(); return; }
    makeRoom();
    setOpen(true);
    setPresses((n) => n + 1);
  };
  // He goes on in the field under his sent words: it shows again, drawn before what he types lands in it, and clear of the card's pinned last row.
  const again = () => { const field = fieldIn(root.current), byPage = taken.current; taken.current = false; if (field && byPage) jumpTo(field, { block: 'nearest' }); if (!field || (open && !sent)) return; const at = open ? (light ? fieldStays(field, sentFrom(field)) : null) : asMessage && !light ? null : fieldStays(field, seated(field) ? sentFrom(field) : readyFrom.current); flushSync(() => { makeRoom(); setOpen(true); }); keepField(at); jumpTo(field, { block: 'nearest' }); };
  const onWords = (value: string) => {
    if (value) { makeRoom(); went.current = false; }
    if (!onWay.current) noteBegun(draft, value, at, undefined, hadTo(t), over?.(), leftOpen(), standsHere());
  };
  const send = async (text: string, images?: ImageAttachment[]): Promise<boolean> => {
    const begun = typedOn(), leaving = [...new Set([...(begun.leaves ?? []), ...leftOpen(begun.onAsk)])], its = leaving.length ? { ...begun, leaves: leaving } : begun;
    // Its exact height: a rounded one moved what is under it by a pixel (390 px wide).
    const mine = (below || to.stays) && root.current ? sentNow(t, text, { from: 'reply', drewTo: hadTo(t, draft, undefined, leaving), height: root.current.getBoundingClientRect().height, images, re: boxReplyRef(t, its)?.re, ...(asMessage && begun.onAsk ? { reply: begun.onAsk } : {}), ...(leaving.length ? { leaves: leaving } : {}), run: request ?? to.request ?? `reply ${b.key} ${b.at}` }) : null;
    // In a Request his words are a message over the field at once, and the field, with all under it, stays where it is.
    // At a question he answered it stands there with words under it: the field itself is what stays, never the Request's end, which lies far below (718 px).
    if (mine && asMessage) { const field = fieldIn(root.current); setPlace((standsAt() && field && fieldStays(field, sentFrom(field))) || replyStays(keyRef.current?.closest('[data-testid="org-thread-entry"]'))); setBefore((all) => [...all, mine]); }
    else if (mine) { makeRoom(); setSent(mine); }
    const inside = () => !!root.current?.contains(document.activeElement);
    went.current = true;
    setStays(inside());
    // Not taken: his words are in the field again, and so is the focus, unless he went on to type elsewhere.
    const back = () => { if (mine) settle(mine, 'failed'); flushSync(() => { leaves(mine); setBefore((all) => all.filter((s) => s !== mine)); }); if (!typingOutside(root.current)) fieldIn(root.current)?.focus({ preventScroll: true }); };
    onWay.current++;
    const ok = await to.send(its, text, images, asksOf(draft)).catch((e: unknown) => { back(); throw e; }).finally(() => { onWay.current--; });
    if (ok && mine) settle(mine, 'taken');
    if (ok) { forgetBegun(draft); noteBegun(draft, fieldIn(root.current)?.value ?? '', at, undefined, hadTo(t), over?.(), leftOpen(), standsHere()); }
    // Words he typed while it was on its way stay, in the open field; so does the field he is in and typed nothing in yet, unseen under what he sent.
    if (!ok) back(); else if (holds()) makeRoom(mine); else if (!inside() && !onWay.current) setOpen(false);
    return ok;
  };
  // The field takes his next words unseen: under what he sent, or ready for them.
  const unseen = open ? !!sent : ready;
  // Over the field from his Send on, while the server is asked (it keeps the field, for his words if they do not go), then in its place.
  const stand = (s: SentInPlace, height?: number) => <SentStands key={s.at} s={s} there={saidBelow(s) ? (b.key ? SENT_BELOW : SENT_ABOVE) : null} height={height} taller={taller} {...(to.lead ? { lead: to.lead(s) } : { mark: reactionsOf(t.messages.find((m) => filedAs(s, m)), true) })} />;
  const tall = sent ? sent.height + (sent.more ?? 0) : 0, said = sent && stand(sent, open ? undefined : tall);
  return {
    // His messages this box has now, whose words stand under it where he wrote them, or in another place of the card: drawn once.
    stands: b.messages.filter((m) => saidInPlace(to.standing, m) || (!!to.stays && (sent ? [...before, sent] : before).some((s) => filedAs(s, m)))),
    open: asMessage && (open || ready),
    // That one stands ready for his next letter, and is not in sight till it comes.
    unseen: asMessage && ready && !open,
    key: asMessage ? <OpenReply rowRef={keyRef as RefObject<HTMLDivElement>} className="org-thread-box-reply-key" testId="org-thread-box-reply" name={replyName(name)} word={word} onOpen={press} onLeave={() => { if (!onWay.current) setOpen(false); }}>{(open || ready) && (
      <div ref={root} data-testid="org-thread-box-reply-field" data-ready={open ? undefined : ''}
        onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented && !holds()) { e.preventDefault(); e.stopPropagation(); close(); } }}
        onPointerDownCapture={his.onPointerDownCapture} onFocus={() => { his.gotIn(); setStays(true); left.onFocus(); }} onBlur={(e) => { his.gotOut(e.relatedTarget); if (document.activeElement !== e.target) setStays(false); left.onBlur(e); }} onCompositionStart={again} onInput={again} onPaste={again}>
        <FollowUp threadId={t.id} title={t.title} owner={to.owner} cardOwner={t.owner} placeholder={word} box={{ key: b.key, name }} draft={draft} inRow stayLive onSend={send} onWords={onWords} />
      </div>)}</OpenReply> : <button ref={keyRef as RefObject<HTMLButtonElement>} type="button" className={`${MESSAGE_KEYS.reply} org-thread-box-reply-key${to.keyClass ? ` ${to.keyClass}` : ''}`} data-testid="org-thread-box-reply" aria-expanded={open && (!sent || stays)} data-on={open && !sent ? 'true' : undefined} {...STAY_LIVE} onClick={() => press()}>Reply</button>,
    // One whose message stands in another box of the card, never in this Request, is said there.
    sent: asMessage ? before.filter((s) => !saidBelow(s) || run.some((x) => x.messages.some((m) => filedAs(s, m)))) : [],
    standReady,
    goesOn: () => { taken.current = true; makeRoom(); setOpen(true); setPresses((n) => n + 1); },
    // Words of his stand in it, sent or not: it stays in sight though its key is gone.
    keeps: !!sent || before.length > 0 || waiting.length > 0,
    writes: waiting.length > 0 || holds(),
    field: <>{asMessage ? null : <>{before.filter((s) => s !== sent).map((s) => stand(s))}{open || unseen ? (
      <div ref={root} className="org-thread-box-reply" data-testid="org-thread-box-reply-field" data-sent={sent ? '' : undefined} data-stays={(sent && stays) || !open ? '' : undefined} data-ready={open ? undefined : ''} style={sent ? { minHeight: tall } : undefined} {...STAY_LIVE}
        onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented && !holds()) { e.preventDefault(); e.stopPropagation(); close(); } }}
        onPointerDownCapture={his.onPointerDownCapture} onFocus={() => { his.gotIn(); setStays(true); }} onBlur={(e) => { his.gotOut(e.relatedTarget); if (document.activeElement !== e.target) { setStays(false); if (!holds()) unready(); } }} onCompositionStart={again} onInput={again} onPaste={again}>
        <div className="org-thread-box-field" inert={!!sent && !stays}><FollowUp threadId={t.id} title={t.title} owner={to.owner} cardOwner={t.owner} placeholder={'Reply\u2026'} box={{ key: b.key, name }} draft={draft} stayLive onSend={send}
          onWords={onWords} /></div>
        {said}
      </div>
    ) : said}</>}{!only && more.current.map((k) => <MoreReply key={k} t={t} b={b} to={to} run={run} draft={k} over={over} />)}</>,
  };
}
