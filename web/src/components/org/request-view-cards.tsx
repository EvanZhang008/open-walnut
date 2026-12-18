/**
 * One request on the new Threads screen (experiment threads_request_view) and the cards under it
 * (request-view-model.ts). His request is NOT a card: his words, whole, with their pictures, and the
 * readable version beside them when one is stored for these words (the user, 2026-12-08: "my question
 * can be long and has picture"). The cards are the node's replies, each named (A1, A2; B1 for the next
 * round) in one rounded frame with its own Acknowledge and Reply; a decision is one card with its
 * choices and its field (request-view-decision.tsx). A card he acted on greys in place, saying what he
 * did (useRequestStay.ts), with its Undo and its Reply, and keeps its size, as does every row under it
 * (the "Acknowledge n replies" row, an open Reply field): nothing below his press moves.
 */
import { EmptyState } from '@/components/common/EmptyState';
import { useDrawnSoon, useStandIn } from './cards-soon';
import { useEffect, useRef, useState } from 'react';
import type { Task } from '@open-walnut/core';
import type { OrgThread } from '@/api/org-threads';
import { AgentText } from '@/components/common/AgentText';
import { NoticeStatus, type NoticeTone } from '@/components/common/NoticeCard';
import { DisclosureButton } from '@/components/controls';
import { usePageViewOf } from '@/utils/view-memory';
import { useThreadToast } from '@/components/sessions/ThreadPanelToast';
import { Answer, Words, clock } from './thread-card-text';
import { FollowUp } from './thread-card-answer';
import { FollowUpRefused } from './thread-follow-up-send';
import { ThreadLayerMenu } from './ThreadLayerMenu';
import { branchOutRefusal } from '@/utils/server-sends';
import { THREAD_WORDS_SOURCE } from './thread-text-source';
import { bodyWithoutTitle } from './thread-tldr';
import { useOpenerFrom } from './thread-opener-from';
import { showInChat } from './thread-chat-jump';
import { CHAT_ROW_GONE_TEXT } from './thread-card-boxes';
import { useLeaveCard, type CardLeave } from './useLeaveCard';
import type { OrgThreadsState } from './useOrgThreads';
import { CardWriteFailure } from './thread-write-failure';
import { StayLabel } from './stay-label';
import { ACK_WORD, BRANCHED_WORD, BRANCHING_WORD, REPLIED_WORD } from './stay-words';
import { replyAcks } from './thread-card-actions';
import { ackRepliesLabel } from './thread-card-ack';
import { ackAllOf, ackPatchOf, ackSeenOf, askedBy, cardKey, choiceOf, followUpOf, followUpsOf, namesOf, readableOf, readByAck, requestCards, requestMessages, requestNo, REQUEST_GROUP_LABEL, REQUEST_VIEW_PAGE, type CardPlace, type ReplyCard, type RequestEntry } from './request-view-model';
import { ackPress, cardData, KIND_LABEL, pressed, sendTo, sourceOf, Stayed, type CardProps, type RequestActs } from './request-view-parts';
import { DecisionCard } from './request-view-decision';
import { RequestParentLine, StartedHere } from './request-view-tree';
import { branchableRequest, branchResult, shownName, startedAt, startedFrom, type BranchResult } from './request-view-tree-model';
import { BranchOutKey, BranchSent, useRevealed } from './request-view-branch';
import { useCardPin, useRequestPins, type CardPin } from './useCardPin';

export type { RequestActs } from './request-view-parts';

const isFlag = (v: unknown): v is boolean => typeof v === 'boolean';

/**
 * His one Branch out from a card: on its way from his press (`checking` the server takes it, then
 * `sending`); answered, with THIS send's id (`key`, kept by his filed words), by which branchResult
 * finds what it made (request-view-tree-model.ts); or not sent while another box was open (`failed`,
 * said on the card, since its own box is gone).
 */
type CardBranch = { at: 'checking' | 'sending' } | { at: 'sent'; key: string | null; since: number } | { at: 'failed'; why: string };

/** A Branch out that did not go while his Reply box was open: said on the card, his words kept in its box. */
const BRANCH_NOT_SENT = 'Not branched out: it did not go. Your words are kept: press Branch out to send them again.';

/**
 * How long after the send's answer the second write of a card's Branch out (threads-store.ts
 * branchOutFiled) may still be on its way: a reader can see the first write alone (his words filed
 * as a Reply) while the lock is slow, 3 to 5 s seen on a busy Mac. Only after this is "his words
 * stayed a reply" said; the sub-thread's link shows the moment it is here.
 */
const REPLY_ONLY_AFTER_MS = 10_000;

/** His words, whole: the readable version first when one is stored for them, his own words one click away; "Show in chat" where its chat is on screen. */
function HisWords({ e, acts }: { e: RequestEntry; acts: RequestActs }) {
  const readable = readableOf(e);
  const [mine, setMine] = useState(false);
  const toast = useThreadToast();
  const ref = useRef<HTMLDivElement>(null);
  const msgs = requestMessages(e);
  // A thread a task opened names that task, never its id (thread-opener-from.ts).
  const from = useOpenerFrom(e.t.opener);
  if (!msgs.length) {
    // A request the node, a cron job or a trigger opened: its first post is its first card.
    return <p className="org-request-from" data-testid="org-request-from">{from ?? 'Opened by the agent'}</p>;
  }
  const words = <div className="org-request-words-whole" data-testid="org-request-his-words">{msgs.map((m) => <Words key={m.id} m={m} t={e.t} />)}</div>;
  // The chat row of his words (thread-chat-jump.ts), the way a box's bubble jumps; said where he clicked when no chat on screen holds it.
  const jump = acts.chatSid ? () => { if (!showInChat(acts.chatSid, msgs[0]!, ref.current)) toast.show({ text: CHAT_ROW_GONE_TEXT, toastReason: 'failure', ms: 4000 }); } : null;
  const chatKey = jump && <button type="button" className="btn btn-link org-request-link" data-testid="org-request-in-chat" onClick={jump}>Show in chat</button>;
  if (!readable) return <div ref={ref} className="org-request-words" data-testid="org-request-words">{words}{chatKey && <div className="org-request-readable-head">{chatKey}</div>}</div>;
  return (
    <div ref={ref} className="org-request-words is-readable" data-testid="org-request-words" data-showing={mine ? 'his' : 'readable'}>
      <div className="org-request-readable-head">
        <span className="org-request-ai-mark">{mine ? 'Your words' : 'Rewritten by AI'}</span>
        <button type="button" className="btn btn-link org-request-link" data-testid="org-request-words-toggle" onClick={() => setMine((v) => !v)}>{mine ? 'Show rewrite' : 'Show my words'}</button>
        {chatKey}
      </div>
      {mine ? words : (
        <div data-testid="org-request-readable">
          <p className="org-request-readable-title">{readable.title}</p>
          <AgentText text={readable.summary} className="org-request-readable-summary" {...THREAD_WORDS_SOURCE} />
          {/* His pictures stay with the rewrite too. */}
          {msgs.some((m) => m.images?.length) && <AgentText text={msgs.flatMap((m) => m.images ?? []).join('\n\n')} className="org-request-pictures" {...THREAD_WORDS_SOURCE} />}
        </div>
      )}
    </div>
  );
}

function ReplyCardView({ e, c, now, stay, acts, owner, leave, primary, pin }: CardProps & { c: Extract<ReplyCard, { kind: 'reply' | 'compact' }>; owner: Task | undefined; leave: CardLeave; primary: boolean; pin: CardPin }) {
  // The field open under the card: his Reply, or his Branch out's words (a new sub-thread from this reply).
  const [field, setField] = useState<'reply' | 'branch' | null>(null);
  const writing = field !== null;
  // His one Branch out from this card, apart from the field (cardBranch below).
  const [branch, setBranch] = useState<CardBranch | null>(null);
  // Held from his press to the send's answer: a second Branch out from this card never goes meanwhile.
  const branching = useRef(false);
  // The field open now, read when a send answers: its result closes or changes only its own box.
  const fieldNow = useRef(field);
  fieldNow.current = field;
  const [sent, setSent] = useState(false);
  // While a field is open or his Branch out is not settled the card stays in the list it is in (useCardPin.ts).
  useCardPin(writing || branch !== null, cardKey(c), namesOf(c), pin);
  // The height a sent field is held at while the card stays, and whose it is (his Reply's field, or his Branch out's place).
  const [held, setHeld] = useState<{ h: number; of: 'reply' | 'branch' } | null>(null);
  const fieldRef = useRef<HTMLDivElement>(null);
  // The open field's height as the page last drew it (a ResizeObserver reports after a frame is laid
  // out, so at his send it still holds the height with his words in it).
  const drawnH = useRef<number | null>(null);
  useEffect(() => {
    const el = fieldRef.current;
    drawnH.current = null;
    if (!writing || !el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((rows) => { const h = rows[rows.length - 1]?.borderBoxSize?.[0]?.blockSize ?? el.getBoundingClientRect().height; if (h) drawnH.current = h; });
    ro.observe(el);
    return () => ro.disconnect();
  }, [writing]);
  // Earlier / the originals of a fold: kept for this card while he moves about (usePageViewOf: one key, capped).
  const [more, setMore] = usePageViewOf(REQUEST_VIEW_PAGE, 'earlier', `${acts.node}|${e.key}|${cardKey(c)}`, false, isFlag);
  const word = stay.word(e.key, namesOf(c));
  // A Reply sent keeps its field drawn (greyed with the card) till the stay ends: nothing below moves.
  // Then the sent Reply's field closes; a Reply box he opened after a Branch out and has not sent stays.
  const settled = sent || branch?.at === 'sent';
  useEffect(() => { if (!stay.until && settled) { if (sent) setField((f) => (f === 'reply' ? null : f)); setBranch(null); setSent(false); setHeld(null); } }, [stay.until, settled]);
  // "Sent as a reply here" is said only once the second write had its time (REPLY_ONLY_AFTER_MS):
  // till then the filing a reader sees can be the first write alone, and the line stays pending.
  const since = branch?.at === 'sent' ? branch.since : null;
  const [late, setLate] = useState(false);
  useEffect(() => { setLate(false); if (since === null) return; const id = setTimeout(() => setLate(true), REPLY_ONLY_AFTER_MS); return () => clearTimeout(id); }, [since]);
  // A "started from" link to one of the replies this card folds: it opens them.
  useRevealed(acts.reveal, e, (c.kind === 'compact' ? c.replies : c.earlier).map((r) => r.name), () => setMore(true));
  // A numbered request names its replies; one before numbers names what the server's card holds (ackPatchOf).
  const reads = e.r.no !== undefined ? namesOf(c) : [...new Set([...namesOf(c), ...readByAck(e.r, c)])];
  const newest = c.kind === 'compact' ? c.replies[c.replies.length - 1]! : c.reply;
  const patch = c.unread && !word ? ackPatchOf(e, namesOf(c), e.r.no !== undefined ? null : ackSeenOf(e, c, acts.entries(e.t))) : null;
  // Its own Acknowledge: a result for him he has not read, on an open thread (thread-card-actions.ts replyAcks).
  const replyAck = !!patch && replyAcks(e.t, { kind: newest.kind, unread: c.unread });
  // A fold shows its newest reply, said to be that (no summary of the rest), every original under it.
  const label = c.kind === 'compact' ? `${c.name} · ${newest.name}, newest of ${c.replies.length} · ${KIND_LABEL[newest.kind]}` : `${c.name} · ${KIND_LABEL[newest.kind]}`;
  const folded = c.kind === 'compact' ? c.replies : c.earlier;
  const undo = word === ACK_WORD ? acts.undoOf(e, reads) : undefined;
  // Branch out from this reply: a numbered request of this node, an open top-level thread, sub-threads
  // on (a sub-thread's own would hang on the root: one level is stored).
  const canBranch = !!acts.tree && acts.canSend && e.r.no !== undefined && !e.r.node && !e.t.closed && !acts.tree.isBranch(e.t.id);
  // "Branched out" only once the sub-thread is here; his words kept as a reply here say so (branchResult).
  // Meanwhile no word and no tick: the pending line says it is on its way.
  const found: BranchResult = branch?.at === 'sent' && acts.tree ? branchResult(acts.tree.threads(), e, branch.key) : null;
  const result: BranchResult = found && ('made' in found || late) ? found : null;
  const pending = branch?.at === 'checking' || branch?.at === 'sending';
  const said = word === BRANCHING_WORD ? (result ? ('made' in result ? BRANCHED_WORD : REPLIED_WORD) : undefined) : word;
  const toggle = (to: 'reply' | 'branch') => setField((f) => (f === to ? null : to));
  return (
    <li className={`ask-card org-request-card org-request-frame${c.unread && !word ? ' is-unread' : ''}`} data-testid="org-request-card" data-key={cardKey(c)} {...cardData(c, word, stay.until)}>
      <Answer text={newest.text} title={e.t.title} at={newest.at} by={label} known={!c.unread || !!word} now={now} testId="org-request-reply" source={sourceOf(newest)} />
      {folded.length > 0 && (
        <div className="org-request-earlier" data-testid={c.kind === 'compact' ? 'org-request-originals' : 'org-request-earlier'}>
          <DisclosureButton expanded={more} className="org-request-earlier-toggle" data-testid="org-request-earlier-toggle" onClick={() => setMore((v) => !v)}>
            {c.kind === 'compact' ? `All ${folded.length} replies` : `Earlier (${folded.length})`}
          </DisclosureButton>
          {more && <ul className="org-request-earlier-list">{folded.map((r) => {
            // Never its title again (thread-tldr.ts bodyWithoutTitle).
            const said = bodyWithoutTitle(r.text, e.t.title);
            return <li key={r.name} data-testid="org-request-earlier-item" data-name={r.name}><span className="org-request-name">{r.name}</span>{said.trim() && <> <AgentText text={said} compact inline className="org-request-earlier-text" {...sourceOf(r)} /></>}</li>;
          })}</ul>}
        </div>
      )}
      <div className="ask-card-answer org-request-keys">
        {/* No Clear all where Reply stays live in the row: at the rail's width it covered Reply (tests/web/ack-clear-guard.test.ts EXEMPT). */}
        <Stayed word={said} clear={acts.canSend ? null : acts.clear} {...(undo ? { undo } : {})} />
        {replyAck && <button type="button" className={`btn${primary ? ' btn-primary' : ''}`} data-testid="org-request-ack" onClick={() => { acts.focusOn(e.key, c.name); void ackPress(acts, leave, e, reads, patch!); }}>Acknowledge</button>}
        {/* Reply stays on a greyed card too (the design's rule 12): the one key there besides its Undo. */}
        {acts.canSend && <button type="button" className="btn" data-testid="org-request-reply-key" data-stay-live="" aria-expanded={field === 'reply'} onClick={() => toggle('reply')}>Reply</button>}
        {canBranch && (!branch || branch.at === 'failed') && <button type="button" className="btn" data-testid="org-request-branch-reply" aria-expanded={field === 'branch'} onClick={() => { if (branch) setBranch(null); toggle('branch'); }}>Branch out</button>}
      </div>
      {field === 'branch' && !branch && <p className="org-request-note" data-testid="org-request-branch-note">Starts a new sub-thread from {shownName(c)} with your words; {shownName(c)} stays here.</p>}
      {/* His Branch out, apart from the field: on its way, then what it came to (the sub-thread's link).
          It holds the field's height as he sent (nothing below moves) till his Reply opens under it, at once. */}
      {branch && acts.tree && (
        <div className="org-request-field" data-stay-live="" style={held?.of === 'branch' && field !== 'reply' ? { minHeight: held.h } : undefined}>
          <BranchSent result={result} pending={pending} bound={branch.at !== 'sent' || !!branch.key} failed={branch.at === 'failed' ? branch.why : null} nav={acts.tree.nav} />
        </div>
      )}
      {writing && (
        // Its height when he sent is kept while the card stays (an emptied composer is shorter): nothing below moves.
        // A Branch out on its way: the field is hidden (not gone, so a refused send puts his words back), no box to type in.
        <div className="org-request-field" data-stay-live="" ref={fieldRef} style={field === 'branch' && branch && branch.at !== 'failed' ? { display: 'none' } : held?.of === 'reply' ? { minHeight: held.h } : undefined}>
          <FollowUp key={field} threadId={e.t.id} title={e.t.title} owner={owner} failure={leave.failure} placeholder="" box={{ key: `${e.key}|${cardKey(c)}${field === 'branch' ? '|branch' : ''}`, name: field === 'branch' ? `new sub-thread from ${shownName(c)}` : c.name }}
            onSend={async (text, images) => {
              // Held from the press at its height as last drawn (the composer empties itself before this
              // runs), so it is never drawn shorter; let go if the send did not go.
              const h = drawnH.current ?? fieldRef.current?.getBoundingClientRect().height;
              if (field === 'branch') {
                // One Branch out per card, locked from his press (before the server is asked): the box is
                // hidden at once, so there is no empty box to type a second one in, and none goes.
                if (branching.current) return false;
                branching.current = true;
                if (h) setHeld({ h, of: 'branch' });
                setBranch({ at: 'checking' });
                // It did not go: said on the box when it is still open (his words back in it), else on the card.
                const notSent = (why: string | null): false => {
                  branching.current = false;
                  setHeld(null);
                  if (fieldNow.current === 'branch') { setBranch(null); if (why) throw new FollowUpRefused(why); return false; }
                  setBranch({ at: 'failed', why: why ?? BRANCH_NOT_SENT });
                  return false;
                };
                // Only to a server that makes a sub-thread now (its words why, his words kept).
                const why = await branchOutRefusal();
                if (why) return notSent(why);
                let key: string | null = null;
                setBranch({ at: 'sending' });
                const ok = await pressed(acts.press(e, namesOf(c), BRANCHING_WORD), sendTo(acts, leave, e, c, text, images, false, (id) => { key = id; }));
                if (!ok) return notSent(null);
                branching.current = false;
                setBranch({ at: 'sent', key, since: Date.now() });
                // Its own box closes; a Reply box he opened meanwhile stays open.
                setField((f) => (f === 'branch' ? null : f));
                return true;
              }
              if (h) setHeld({ h, of: 'reply' });
              const ok = await pressed(acts.press(e, namesOf(c), REPLIED_WORD), sendTo(acts, leave, e, c, text, images));
              if (ok) setSent(true); else setHeld(null);
              return ok;
            }} />
        </div>
      )}
    </li>
  );
}

/** A write of his on this thread that did not go, said where its cards are (thread-write-failure.tsx). */
export function ThreadWriteFailure({ t, state }: { t: OrgThread; state: OrgThreadsState }) {
  return <CardWriteFailure failure={useLeaveCard(state, t.id).failure} />;
}

/**
 * One request: who asked and its number, his words whole, its cards in sight, and on the thread page
 * (`page`) its status, what it follows up, and the cards he has read folded behind one line.
 */
export function RequestBlock(props: CardProps & { name: string; owner: Task | undefined; page?: boolean }) {
  // Past the list's first requests: who asked and when now, its words and cards a frame or two
  // after (cards-soon.tsx). A thread's page draws its requests at once.
  const drawn = useDrawnSoon(`request:${props.e.key}`, props.page === true);
  if (drawn) return <RequestBlockDrawn {...props} />;
  return <RequestSoon {...props} />;
}

/** A request not drawn yet: who asked and when. On screen, it draws next; pressed, at once (cards-soon.tsx). */
function RequestSoon({ e, name, now }: Pick<CardProps, 'e' | 'now'> & { name: string }) {
  const stand = useStandIn(`request:${e.key}`);
  return (
    <section className="org-request is-soon" data-testid="org-request-soon" data-key={e.key} ref={stand.ref} onPointerDown={stand.onPointerDown}>
      <header className="org-request-head"><span className="org-request-who">{askedBy(e, name)} · {clock(e.r.at, now)}</span></header>
    </section>
  );
}

function RequestBlockDrawn({ e, name, now, stay, acts, owner, page = false }: CardProps & { name: string; owner: Task | undefined; page?: boolean }) {
  // A card he is busy on stays in the list it is drawn in (useCardPin.ts).
  const pins = useRequestPins();
  const { cards, read, holding } = requestCards(e.r, stay.clock(now), stay.kept(e.key), pins.byName);
  const leave = useLeaveCard(acts.state, e.t.id);
  const [readOn, setReadOn] = usePageViewOf(REQUEST_VIEW_PAGE, 'read', `${acts.node}|${e.key}`, false, isFlag);
  // A "started from" link to a reply he has read: its fold opens.
  useRevealed(acts.reveal, e, read.flatMap((c) => namesOf(c)), () => setReadOn(true));
  const [following, setFollowing] = useState(false);
  // The names his "Acknowledge n replies" greyed, while they stay (its Undo is that press's).
  const [footPressed, setFootPressed] = useState<readonly string[] | null>(null);
  const greyed = (c: ReplyCard) => !!stay.word(e.key, namesOf(c));
  const all = ackAllOf(e, cards.filter((c) => !greyed(c)), acts.entries(e.t));
  // The row as it stood at his press, kept (its key hidden) while the stay runs: nothing below it moves.
  const held = !all && stay.until ? ackAllOf(e, cards.map((c) => (greyed(c) ? { ...c, unread: true } as ReplyCard : c)), acts.entries(e.t)) : null;
  useEffect(() => { if (!stay.until) setFootPressed(null); }, [stay.until]);
  const replyable = cards.some((c) => c.kind !== 'decision');
  const no = requestNo(e.r);
  const asking = cards.some((c) => c.kind === 'decision' && c.open);
  // One blue key per request: its decision's recommended choice; else "Acknowledge n replies"; else the first card's Acknowledge.
  const primaryAt = asking || all ? -1 : cards.findIndex((c) => c.kind !== 'decision' && c.unread && !greyed(c));
  const card = (c: ReplyCard, i: number, at: CardPlace) => (c.kind === 'decision'
    ? <DecisionCard key={cardKey(c)} e={e} c={c} now={now} stay={stay} acts={acts} owner={owner} pin={{ at, set: pins.set }} />
    : <ReplyCardView key={cardKey(c)} e={e} c={c} now={now} stay={stay} acts={acts} owner={owner} leave={leave} primary={at === 'sight' && i === primaryAt} pin={{ at, set: pins.set }} />);
  const follows = page ? noOf(followUpOf(e)) : null;
  const followUps = page ? followUpsOf(e).map(noOf).filter((n): n is number => n !== null) : [];
  // His final choice on an answered decision among the cards he has read.
  const answered = read.reduce<string | null>((m, c) => (c.kind === 'decision' && !c.open ? choiceOf(e, c.reply) ?? m : m), null);
  const allUndo = footPressed && held ? acts.undoOf(e, footPressed) : undefined;
  return (
    <section className="org-request" data-testid="org-request" data-key={e.key} data-no={e.r.no ?? ''} data-round={e.r.round} data-status={e.r.status}>
      <header className="org-request-head">
        <span className="org-request-who" data-testid="org-request-who">{askedBy(e, name)}{no ? <>{' · '}<RequestLink t={e.t} no={e.r.no!} acts={acts} testId="org-request-no" /></> : ''} · {clock(e.r.at, now)}</span>
        {page && <span data-testid="org-request-status" data-status={e.r.status}><NoticeStatus tone={STATUS_TONE[e.r.status]} whole>{REQUEST_GROUP_LABEL[e.r.status]}</NoticeStatus></span>}
        {!replyable && acts.canSend && !e.t.closed && <button type="button" className="btn btn-link org-request-link" data-testid="org-request-follow" aria-expanded={following} onClick={() => setFollowing((v) => !v)}>Follow up</button>}
        {acts.tree && branchableRequest(e, acts.tree.isBranch(e.t.id)) && <BranchOutKey e={e} tree={acts.tree} />}
      </header>
      {follows && <p className="org-request-note" data-testid="org-request-follows">Follow-up to <RequestLink t={e.t} no={follows} acts={acts} /></p>}
      <HisWords e={e} acts={acts} />
      {following && <FollowUp threadId={e.t.id} title={e.t.title} owner={owner} failure={leave.failure} placeholder="" box={{ key: e.key, name: no ?? e.r.round }} onSend={async (text, images) => { const ok = await sendTo(acts, leave, e, null, text, images, true).catch(() => false); if (ok) setFollowing(false); return ok; }} />}
      {e.r.shared?.length ? <p className="org-request-note" data-testid="org-request-shared">Answered with {e.r.shared.map((s) => `#${s.no} ${s.name}`).join(', ')}</p> : null}
      {cards.length > 0 && <ol className="org-request-cards">{cards.map((c, i) => card(c, i, 'sight'))}</ol>}
      {all && <div className="ask-card-answer org-request-foot"><button type="button" className={`btn${asking ? '' : ' btn-primary'}`} data-testid="org-request-ack-all" onClick={() => { setFootPressed(all.names); acts.focusOn(e.key, ''); void ackPress(acts, leave, e, all.names, all.patch); }}>{ackRepliesLabel(all.n)}</button></div>}
      {held && (
        <div className="ask-card-answer org-request-foot is-stayed" data-testid="org-request-foot-held">
          {footPressed && <StayLabel on scope=".org-request-foot" place="end" word={`${held.n} replies acknowledged`} clear={acts.clear} {...(allUndo ? { undo: allUndo } : {})} />}
          <button type="button" className="btn" tabIndex={-1} aria-hidden="true">{ackRepliesLabel(held.n)}</button>
        </div>
      )}
      {!cards.length && holding && <p className="org-request-note" data-testid="org-request-holding">{name} said: {holding.text}</p>}
      {!cards.length && !holding && !read.length && e.r.status === 'working' && <EmptyState size="row" title="No reply yet" testId="org-request-no-reply" />}
      {page && e.r.status === 'working' && cards.length > 0 && <p className="org-request-note" data-testid="org-request-still">Still working on the rest</p>}
      {page && acts.tree && <StartedHere branches={startedAt(acts.tree.branches(e.t.id), e)} nav={acts.tree.nav} />}
      {followUps.length > 0 && <p className="org-request-note" data-testid="org-request-followups">Follow-ups: {followUps.map((n, i) => <span key={n}>{i ? ', ' : ''}<RequestLink t={e.t} no={n} acts={acts} /></span>)}</p>}
      {read.length > 0 && (page || !cards.length || read.some((c) => namesOf(c).some((n) => pins.byName.get(n) === 'read'))) && (
        <div className={`org-request-read${readOn ? ' is-open' : ''}`} data-testid="org-request-read">
          <DisclosureButton expanded={readOn} className="org-request-read-toggle" data-testid="org-request-read-toggle" onClick={() => setReadOn((v) => !v)}>
            {`${read.length} read ${read.length === 1 ? 'reply' : 'replies'}`}
          </DisclosureButton>
          {/* His answer to a decision stays in sight on the folded line (the decision itself is behind it). */}
          {!readOn && answered && <span className="org-request-note" data-testid="org-request-read-choice">Your answer: {answered}</span>}
          {readOn && <ol className="org-request-cards is-read">{read.map((c, i) => card(c, i, 'read'))}</ol>}
        </div>
      )}
    </section>
  );
}

/** "#57" of a request drawn as "#57" (followUpOf), as its number. */
const noOf = (drawn: string | null): number | null => { const n = drawn ? Number(drawn.slice(1)) : NaN; return Number.isSafeInteger(n) ? n : null; };

/** A request's number as a link: opens its thread's page at that request (on that page, brings it into view). */
function RequestLink({ t, no, acts, testId = 'org-request-ref' }: { t: OrgThread; no: number; acts: RequestActs; testId?: string }) {
  return <button type="button" className="btn btn-link org-request-no" data-testid={testId} data-no={no} onClick={() => acts.open(t.id, no)}>#{no}</button>;
}

/** A request's status on the thread page: a dot and its word (NoticeStatus), red only where it needs him. */
const STATUS_TONE: Record<RequestEntry['r']['status'], NoticeTone> = { needs: 'error', fyi: 'muted', working: 'ok', done: 'muted' };

/**
 * A thread's header over its requests of one group: its number and title (opens the thread page), how
 * many more of its requests stand elsewhere (quiet words, never a second link), Reopen on a closed one.
 */
export function ThreadHeader({ t, elsewhere, onOpen, state, tree }: { t: OrgThread; elsewhere: number; onOpen: () => void; state: OrgThreadsState; tree?: RequestActs['tree'] }) {
  const tno = (t as OrgThread & { tno?: number }).tno;
  return (
    <>
      <header className="org-request-thread-head">
        <button type="button" className="btn btn-link org-request-thread-title" data-testid="org-request-thread-open" onClick={onOpen}>{tno ? `T${tno} ` : ''}{t.title}</button>
        {elsewhere > 0 && <span className="org-request-note" data-testid="org-request-elsewhere">{elsewhere} more {elsewhere === 1 ? 'request' : 'requests'} in this thread</span>}
        {t.closed && <button type="button" className="btn btn-sm org-request-reopen" data-testid="org-thread-reopen" onClick={() => void state.update(t.id, { reopen: true })}>Reopen</button>}
        {/* Move under... and Take out, as every card has them (threads_layers; nothing where no layers are drawn). */}
        {tree && <ThreadLayerMenu t={t} />}
      </header>
      {/* A sub-thread says its parent under its title (request-view-tree.tsx). */}
      {tree && <RequestParentLine line={tree.parents.get(t.id)} from={startedFrom(t)} nav={tree.nav} />}
    </>
  );
}
