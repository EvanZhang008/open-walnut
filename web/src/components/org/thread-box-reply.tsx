/**
 * His Reply on ANY conversation of a boxed card, whatever its status (threads_box_input; 2026-12-22, the
 * user: he must be able to reply to every conversation at any time, an acknowledged one too). While a
 * decision was open the card's one field answered it, and no other box had a way to reply.
 *
 * Every box's foot has a quiet Reply key (answer, waiting, update, first post, decision, combined; behind
 * Earlier; greyed in its stay), the one drawn by useBoxReply for every card kind. Its press opens a field
 * under that box, focused, and nothing above it moves: the same on every box, the newest and the decision
 * too (2026-12-23, the user: "click this reply not working at all": there it only put the focus in the
 * card's field at its end). The words go as a Follow up of that box by the path that exists
 * (core/org/thread-box-follow-up.ts): they name it, read only it, and never answer or close the open
 * decision. Under the decision itself they are its answer, by the decision's own send, while the question he
 * began them for is the one asked; once it is not, they are a Follow up, and the box says so. What they name is one
 * rule for this page and the chat's cards (box-reply-ref.ts), on a closed card too.
 *
 * The card's own field stands at its end all the while, open Replies or not (2026-12-24, the user: he can always
 * reply to the whole thread). A Reply he had opened, emptied and scrolled past took it away, and the card seemed
 * to have none.
 *
 * The words are kept under the box's own key until sent, and a card drawn again with words there shows
 * the field again; the decision gone meanwhile, they come into the card's own field (useDecisionWordsBack).
 * Words he began on a card the AI merged into this one, or on a message this box has now, are drawn here too, in the
 * field of their own key (thread-box-draft.ts messageOf): in this one while it holds nothing, else in one under it.
 * They go to the message he wrote them on, and read only what he had before him there.
 * Escape or a second press closes an empty field. Sent, the words stay greyed in the field's place (threads_keys_below). As his Send goes the focus moves to the
 * box's Reply key, never to the card's resting field: his next words there would answer the decision.
 * Guard: tests/web/thread-box-reply.test.ts (every status and every kind of box has the key).
 */
import { useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { Task } from '@open-walnut/core';
import type { ImageAttachment } from '@/api/chat';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { clearDraft, draftHolds, onDraftKeys, readDraftJson, shownDraft, subscribeDraft, writeDraft, writeDraftJson } from '@/utils/drafts';
import { jumpTo } from '@/hooks/scroll-jump';
import { parkAfterSend } from '@/utils/composer-caret-keep';
import { typingOutside } from '@/utils/focus-unless-typing';
import { insideAwayHome } from '@/utils/home-away';
import { STAY_LIVE } from '@/utils/stay-live';
import { boxReplyRef, readsNone } from './box-reply-ref';
import type { WordsSend } from './answer-fields';
import { CardFieldSlotContext } from './card-field-slot';
import { decisionOf, firstWords, lockOf, parsedLock, sameLock } from './card-field-target';
import { Pictures } from '@/components/common/PictureStrip';
import { boxReplyDraftKey, broughtTo, cardDraftKey, cardTargetKey, draftIn, endsIn, repliesIn } from './thread-box-draft';
import { useKeysBelow } from './keys-below';
import { MESSAGE_KEYS } from './message-keys';
import { useHeldState } from '@/hooks/held-state';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useAckStaysList, useAckStaysOf } from './ack-stay-store';
import { decidedStands } from './thread-decided';
import { keepField, replyStays, type FieldStays } from './foot-sent';
import { filedAs, saidInPlace, sentNow, settle, type SentInPlace } from './sent-in-place';
import { FollowUp } from './thread-card-answer';
import { boxRefOf, replyBoxOf, type CardBox, type CardBoxes } from './thread-card-boxes-model';
import type { ThreadBox } from './thread-follow-up-send';
import { ThreadCardId, type CardLeave } from './useLeaveCard';
import { useSeenAtPress } from './stay-seen';
import { asBegun, forgetBegun, moveBegun, noteBegun, type AsBegun } from './words-begun';

type Box = CardBox<OrgThreadMessage>;

/** How a card sends his words from one of its boxes, and the node whose card it is. None: nothing can take them. */
export interface BoxReplyTo {
  owner: Task | undefined;
  send: (b: Box, text: string, images?: ImageAttachment[]) => Promise<boolean>;
  /** The open decision's own send, where it is not registered with the card's slot (a task below's own ask). */
  answer?: WordsSend;
  /** The words sent from a Reply that a box of the card says now (sent-in-place.ts). Left out: boxes drawn apart, each message its own item, so filed words are said there. */
  said?: ReadonlySet<SentInPlace>;
  /** The words stay where he wrote them for as long as the box is drawn, also once an item of their own says them (the Time view: "see below" left a blank the field's height). */
  stays?: true;
  /** With `stays`: all that stands sent on the card, so no box of it says those words again. */
  standing?: readonly SentInPlace[];
  /** Told as what he sent stands in the box, and as it no longer does: a list that draws his words as an item of their own (the Time view). */
  stood?: (s: SentInPlace, on: boolean) => void;
}

/** His words from box `b`, through the card's one leave path; `send` gets what they name. */
export function replyFromBox(leave: CardLeave, t: OrgThread, b: Box & AsBegun, text: string, send: (box?: ThreadBox) => Promise<boolean>): Promise<boolean> {
  const ref = boxReplyRef(t, b);
  return ref
    ? leave.boxWords({ re: ref.re, seen: readsNone(ref) || (ref.at === undefined && !ref.replies?.length) ? null : b.ack, key: b.key }, text, () => send(ref))
    : leave.words('follow-up', text, () => send());
}

/** All the height `el` takes in a column, its margins too. */
const roomOf = (el: HTMLElement): number => { const s = getComputedStyle(el); return el.getBoundingClientRect().height + parseFloat(s.marginTop) + parseFloat(s.marginBottom); };
const fieldIn = (el: Element | null | undefined) => el?.querySelector<HTMLTextAreaElement>('textarea') ?? null;
/** The focus into `field`, brought into view the way every jump of a Threads list is (the list's keepers told first). */
const goTo = (field: HTMLTextAreaElement | null) => { if (!field) return; field.focus({ preventScroll: true }); jumpTo(field, { block: 'nearest' }); };

/** What the words under the decision were begun for (card-field-target.ts FieldLock), beside their draft. */
const begunKey = (draft: string): string => `${draft}:for`;
/** The threads whose decision takes his words now: they are on their way, never brought back into the card's field. */
const answering = new Set<string>();
/** In the place of words he sent, once a message of the card says them. */
const SENT_BELOW = 'Sent, see below';
/** The same at a card's end (useWordsAtEnd): the message stands over the field. */
const SENT_ABOVE = 'Sent, see above';
const GONE = 'That question is no longer open: this goes as a reply here';
/** Over words begun as a reply elsewhere, open again in the decision's field. */
const REPLY_HERE = 'This goes as a reply here, not as your answer';

/** The decision left the card while his words waited in its Reply: into the card's own field, with what they were begun for, when that is empty. */
export function useDecisionWordsBack(threadId: string, decision: { key: string } | null): void {
  const last = useRef(decision?.key ?? 'decision');
  if (decision) last.current = decision.key;
  const open = !!decision;
  // One he answered stands on the card yet: its words are where he wrote them, till the stay that holds it is over.
  const stays = useAckStaysList(), card = useContext(ThreadCardId);
  const held = useAckStaysOf((m) => m.stays.has(threadId));
  useEffect(() => {
    if (open || answering.has(threadId) || (held && decidedStands(stays, card))) return;
    const from = boxReplyDraftKey(threadId, last.current), to = cardDraftKey(threadId), words = shownDraft(from);
    if (!words.trim() || shownDraft(to).trim()) return;
    const begun = parsedLock(readDraftJson<unknown>(begunKey(from)));
    if (begun) writeDraftJson(cardTargetKey(threadId), begun);
    moveBegun(from, to);
    writeDraft(to, words);
    clearDraft(from);
    clearDraft(begunKey(from));
  }, [threadId, open, held, stays, card]);
}

/** The words he left in the card's own field for this decision, into its Reply as it opens; they stay while that field keeps something of its own (a picture, words for another question). */
function takeCardWords(t: OrgThread, into: string, card: Element | null | undefined): void {
  if (card?.querySelector('.is-card-field img, .ask-card > .ask-card-answer .org-answer-words img')) return;
  const from = cardDraftKey(t.id), words = shownDraft(from);
  if (!words.trim()) return;
  const begun = parsedLock(readDraftJson<unknown>(cardTargetKey(t.id)));
  if ((begun && !sameLock(begun, lockOf(decisionOf(t)))) || shownDraft(into).trim()) return;
  writeDraftJson(begunKey(into), lockOf(decisionOf(t)));
  moveBegun(from, into);
  writeDraft(into, words);
  clearDraft(from);
  clearDraft(cardTargetKey(t.id));
}

/** One more field under a box: words he began elsewhere, while the box's own field has some. */
function MoreReply({ t, b, to, run, draft }: { t: OrgThread; b: Box; to: BoxReplyTo; run: readonly Box[]; draft: string }) {
  return <>{useBoxReply(t, b, to, run, undefined, draft).field}</>;
}

/**
 * Over the card's own field: words he began on a thread merged into this one, with no message of his here they are for
 * (endsIn). Each in a field of its own key, for as long as the card is drawn. They go where the card's own field's
 * would, and read nothing: what he had before him was the other thread.
 */
export function useWordsAtEnd(t: OrgThread, boxes: CardBoxes<OrgThreadMessage>, to: BoxReplyTo | null): ReactNode {
  const all = [...(boxes.decision ? [boxes.decision] : []), ...boxes.open, ...boxes.earlier];
  useSyncExternalStore(onDraftKeys, () => endsIn(t, all).join('\n'));
  const drawn = useRef<string[]>([]);
  drawn.current = [...new Set([...drawn.current.filter((k) => broughtTo(t, k) && !draftIn(t, all, k)), ...endsIn(t, all)])];
  const near = replyBoxOf(boxes);
  const b: Box = { key: '', ackId: near ? boxRefOf(near, t.messages).re : 'description', kind: 'update', messages: [], text: t.title, at: '', ack: null };
  return to && drawn.current.map((k) => <MoreReply key={k} t={t} b={b} to={to} run={[b]} draft={k} />);
}

/** Box `b`'s Reply: its key, for the box's foot, and its field, under that foot while open. Neither with nothing to take the words, nor on new words alone of a box held above (`part`: that box has them).
 * `run`: the boxes this one Reply stands for (a Request's). `request`: that Request, whose card draws all he sent from here (`sent`) as messages of his in it, the last in the room the field had (`room`).
 * `only`: that draft alone, one more field. */
export function useBoxReply(t: OrgThread, b: Box, to: BoxReplyTo | null | undefined, run: readonly Box[] = [b], request?: string, only?: string): { key: ReactNode; field: ReactNode; stands?: readonly OrgThreadMessage[]; sent: readonly SentInPlace[]; room: SentInPlace | null } {
  const own = boxReplyDraftKey(t.id, b.key);
  // Drawn anew once words are saved here after it was drawn: the last ones typed on a card as it was merged away.
  useSyncExternalStore(onDraftKeys, () => (only ? '' : repliesIn(t, run).join('\n')));
  const waiting = only ? [only] : repliesIn(t, run);
  const here = (k: string) => k === own || waiting.includes(k) || !!draftIn(t, run, k);
  // The draft this field shows: the one it was opened with for as long as it is open, then the first that waits here.
  const [draft, setDraft] = useState(waiting[0] ?? own);
  const [open, setOpen] = useState(() => draftHolds(draft));
  // Those with a field of their own under it: each keeps it while its message is here, sent or emptied too, so nothing under it moves.
  const more = useRef<string[]>([]);
  more.current = more.current.filter(here);
  const next = open && here(draft) ? draft : waiting.find((k) => !more.current.includes(k)) ?? own;
  if (next !== draft) { setDraft(next); setOpen(draftHolds(next)); }
  for (const k of waiting) if (k !== next && !more.current.includes(k)) more.current.push(k);
  // Words of another card, or of another message than this box is named by: they go to that one.
  const wrote = draft === own ? null : draftIn(t, run, draft);
  // That box as it is where its send names that message; else the message alone, which reads nothing.
  const at = !wrote ? b : boxRefOf(wrote.box, t.messages).re === wrote.m ? wrote.box : { ...wrote.box, ackId: wrote.m, ack: null };
  // Each press that opens it puts the focus in it, once it is drawn; a card drawn with words kept takes no focus.
  const [presses, setPresses] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const keyRef = useRef<HTMLButtonElement>(null);
  const slot = useContext(CardFieldSlotContext);
  const decides = b.kind === 'decision' && !wrote;
  const begun = () => parsedLock(readDraftJson<unknown>(begunKey(draft)));
  const [gone, setGone] = useState(false);
  // A send on its way owns what his words were begun over until it settles (the composer empties as it sends).
  const onWay = useRef(false);
  const cardNow = useSeenAtPress(t.id);
  // threads_keys_below: what he sent stays greyed where he wrote it, at the field's height, so nothing under it moves
  // (2026-12-23, the user: "keep whatever it is, just gray out"; the field closing moved the card 77 px).
  const below = useKeysBelow();
  const [sent, sentRef, setSent] = useHeldState<SentInPlace | null>(null);
  const asMessage = request !== undefined;
  // The one in the field's room as drawn last: a send that settles late asks it, never the one of its own render.
  const sentNowRef = useRef<SentInPlace | null>(null);
  useLayoutEffect(() => { sentNowRef.current = sent; }, [sent]);
  // What he sent from here before the one in the field's room, in order: it stands here for as long as he is on the card, a message in a Request, else in a line over the field.
  const [before, setBefore] = useState<readonly SentInPlace[]>([]);
  // The field is his again: what stood in its room stands with those before it (2026-12-26: on a decision he answered it was dropped
  // for its own message, which a card his press holds does not draw, and only his last words were left). One a box of its own says is left to it.
  // Each keeps its place in the order: the server may take the first only after the next went, which then holds the room.
  const leaves = (s: SentInPlace | null) => { if (sentRef.current === s) setSent(null); };
  // His sentence comes in over the field he types in: the field stays where it is, the list goes up (foot-sent.ts).
  const [stays, setStays] = useState<FieldStays | null>(null);
  useLayoutEffect(() => {
    if (!stays) return;
    keepField(stays);
    // Held lower by a message he has not read at the list's top: never under a pinned row, nor off the list's end.
    const field = typingOutside(root.current) ? null : fieldIn(root.current);
    if (field) jumpTo(field, { block: 'nearest' });
  }, [stays]);
  const makeRoom = (s = sent) => {
    // The field may have closed since (the server took the words): his sentence has its room then, and it comes back there.
    if (s && s === sentNowRef.current) setStays(replyStays(keyRef.current?.closest('[data-testid="org-thread-entry"]')));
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
  useEffect(() => { if (presses) goTo(fieldIn(root.current)); }, [presses]);
  // Words written into this field elsewhere (another window) are in sight at once.
  useEffect(() => subscribeDraft(draft, (words) => { if (words.trim()) setOpen(true); }), [draft]);
  if (!to || b.part) return { key: null, field: null, sent: before, room: null };
  // Words or a picture in it: kept, never closed away.
  const holds = () => !!fieldIn(root.current)?.value.trim() || !!root.current?.querySelector('img');
  const close = () => { setOpen(false); keyRef.current?.focus({ preventScroll: true }); };
  const press = () => {
    // While his words are on their way they stand over the field: he wants to write more, so it is his again.
    if (open && sent) { makeRoom(); setPresses((n) => n + 1); return; }
    if (open) { if (holds()) goTo(fieldIn(root.current)); else close(); return; }
    // The decision's own field drawn in this box already (threads_keys_below off, a card of a task below): that one.
    const own = decides ? fieldIn(keyRef.current?.closest('[data-testid="org-thread-entry"]')) : null;
    if (own && (insideAwayHome(own) || getComputedStyle(own).visibility !== 'hidden')) { goTo(own); return; }
    if (decides) takeCardWords(t, draft, keyRef.current?.closest('[data-testid="org-thread"]'));
    makeRoom();
    setOpen(true);
    setPresses((n) => n + 1);
  };
  // What his words under the decision are for: the question asked as they began.
  const onWords = (value: string) => {
    if (!onWay.current) noteBegun(draft, value, at, decides ? cardNow() : undefined);
    // Words begun on any other box say so: opened again in a decision's field that has the same key, they never answer it.
    const now = lockOf(decides ? decisionOf(t) : null);
    const was = begun();
    if (!value.trim()) { if (was && !answering.has(t.id)) clearDraft(begunKey(draft)); setGone(false); return; }
    if (!was) writeDraftJson(begunKey(draft), now);
    setGone(decides && !!was && !sameLock(was, now));
  };
  // They answer it while the question they were begun for is the one asked.
  const answersIt = () => { const was = begun(); return !was || sameLock(was, lockOf(decisionOf(t))); };
  const send = async (text: string, images?: ImageAttachment[]): Promise<boolean> => {
    // Its exact height: a rounded one moved what is under it by a pixel (390 px wide).
    const mine = (below || to.stays) && root.current ? sentNow(t, text, { from: 'reply', height: asMessage ? roomOf(root.current) : root.current.getBoundingClientRect().height, images, re: boxReplyRef(t, asBegun(draft, at, !!wrote))?.re, run: request ?? `reply ${b.key} ${b.at}` }) : null;
    if (mine) { makeRoom(); setSent(mine); }
    // What he types on at once is a new Reply to this box: its field again, opened if it has closed since.
    parkAfterSend(keyRef.current, () => {
      flushSync(() => { makeRoom(mine); setOpen(true); });
      return fieldIn(root.current);
    });
    // Not taken: his words are in the field again, and so is the focus, unless he went on to type elsewhere.
    const back = () => { if (mine) settle(mine, 'failed'); flushSync(() => { leaves(mine); setBefore((all) => all.filter((s) => s !== mine)); }); if (!typingOutside(root.current)) fieldIn(root.current)?.focus({ preventScroll: true }); };
    const answer = decides ? slot?.decision()?.send ?? to.answer : undefined;
    // One answer on its way at a time: words he types on and sends before it is taken are a reply to this box.
    const answers = !!answer && !answering.has(t.id) && answersIt();
    if (answers) answering.add(t.id);
    onWay.current = true;
    const ok = await (answers ? answer(text, images, draft) : to.send(asBegun(draft, at, !!wrote), text, images)).catch((e: unknown) => { back(); throw e; }).finally(() => { onWay.current = false; if (answers) answering.delete(t.id); });
    if (ok && mine) settle(mine, 'taken');
    if (ok) { forgetBegun(draft); noteBegun(draft, fieldIn(root.current)?.value ?? '', at, decides ? cardNow() : undefined); }
    // Words he typed on since were begun for the question he answered: they keep its name, so they never answer the next one.
    if (ok && !holds()) clearDraft(begunKey(draft));
    // Words he typed while it was on its way stay, in the open field; so does the field he went back into and typed nothing in yet.
    if (!ok) back(); else if (!holds() && fieldIn(root.current) !== document.activeElement) setOpen(false); else makeRoom(mine);
    return ok;
  };
  // Over the field from his Send on, while the server is asked (it keeps the field, for his words if they do not go), then in its place.
  const stand = (s: SentInPlace, height?: number) => { const there = saidBelow(s); return <div key={s.at} className="org-thread-box-sent" data-testid="org-thread-box-reply-sent" data-said={there ? 'below' : undefined} style={height === undefined ? undefined : { height }}><div className="org-thread-box-sent-words">{there ? (b.key ? SENT_BELOW : SENT_ABOVE) : s.words}</div>{!there && s.images && <Pictures images={s.images} />}</div>; };
  const said = sent && stand(sent, open ? undefined : sent.height);
  return {
    // His messages this box has now, whose words stand under it where he wrote them, or in another place of the card: drawn once.
    stands: to.stays ? b.messages.filter((m) => saidInPlace(to.standing, m) || (sent ? [...before, sent] : before).some((s) => filedAs(s, m))) : [],
    key: <button ref={keyRef} type="button" className={`${MESSAGE_KEYS.reply} org-thread-box-reply-key`} data-testid="org-thread-box-reply" aria-expanded={open} data-on={open ? 'true' : undefined} {...STAY_LIVE} onClick={press}>Reply</button>,
    // One whose message stands in another box of the card, never in this Request, is said there.
    sent: asMessage ? [...before.filter((s) => s !== sent), ...(sent ? [sent] : [])].filter((s) => !saidBelow(s) || run.some((x) => x.messages.some((m) => filedAs(s, m)))) : [],
    room: asMessage ? sent : null,
    field: <>{!asMessage && before.filter((s) => s !== sent).map((s) => stand(s))}{open ? (
      <div ref={root} className="org-thread-box-reply" data-testid="org-thread-box-reply-field" data-sent={sent ? '' : undefined} hidden={asMessage && !!sent} style={sent && !asMessage ? { minHeight: sent.height } : undefined} {...STAY_LIVE}
        onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented && !holds()) { e.preventDefault(); e.stopPropagation(); close(); } }}>
        <div className="org-thread-box-field" inert={!!sent}><FollowUp threadId={t.id} title={t.title} owner={to.owner} cardOwner={t.owner} placeholder={'Reply\u2026'} box={{ key: b.key, name: firstWords(b.messages[0]?.text ?? b.text ?? '') }} draft={draft} stayLive onSend={send}
          onWords={onWords} {...(decides ? { answers: answersIt, quietFailure: () => !!slot?.decision()?.saysFailure } : {})} />
        {gone && <span className="org-answer-note">{begun()?.to === 'reply' ? REPLY_HERE : GONE}</span>}</div>
        {!asMessage && said}
      </div>
    ) : asMessage ? null : said}{!only && more.current.map((k) => <MoreReply key={k} t={t} b={b} to={to} run={run} draft={k} />)}</>,
  };
}
