/**
 * One request on the new Threads screen (experiment threads_request_view) and the cards under it
 * (request-view-model.ts). His request is NOT a card: his words, whole, with their pictures, and the
 * readable version beside them when one is stored for these words (the user, 2026-12-08: "my question
 * can be long and has picture"). The cards are the node's replies, each named (A1, A2, B1) with its
 * own Acknowledge and Reply; a decision is one card with its choices and its field. A card he acted
 * on greys in place under an overlay saying what he did (useRequestStay.ts), and stays till the stay ends.
 */
import { useState } from 'react';
import type { Task } from '@open-walnut/core';
import type { ImageAttachment } from '@/api/chat';
import type { OrgThread } from '@/api/org-threads';
import { AgentText } from '@/components/common/AgentText';
import { NoticeStatus, type NoticeTone } from '@/components/common/NoticeCard';
import { AskCardFrame } from '@/components/actions/AskCard';
import { AskFoldLine, FOLD_WORDS, useAskFold } from '@/components/actions/AskFold';
import { Answer, Words, clock } from './thread-card-text';
import { ChoiceStatus, FollowUp, useThreadChoice } from './thread-card-answer';
import type { OnFollowUp } from './thread-follow-up-send';
import { threadAnswerSource, THREAD_WORDS_SOURCE } from './thread-text-source';
import { fromLabel } from './thread-reply-entries';
import { DECISION_FIELD } from './thread-decision-words';
import { AskOptions } from './OrgInlineAnswer';
import { useLeaveCard, type CardLeave } from './useLeaveCard';
import type { OrgThreadsState } from './useOrgThreads';
import { CardWriteFailure } from './thread-write-failure';
import { StayLabel } from './useAckStay';
import { ACK_WORD, REPLIED_WORD, choseWord } from './stay-words';
import { replyAcks } from './thread-card-actions';
import { ackRepliesLabel } from './thread-card-ack';
import { ackAllOf, ackPatchOf, ackSeenOf, askedBy, namesOf, readableOf, readByAck, requestCards, requestMessages, requestNo, REQUEST_GROUP_LABEL, type LegacyEntry, type ReplyCard, type RequestEntry } from './request-view-model';
import type { RequestStay } from './useRequestStay';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';

/**
 * What a card's controls need: the node's thread store and its send, each written through the one way
 * a card's control writes (useLeaveCard.ts), and the page's stay that greys the card in place.
 */
export interface RequestActs {
  state: OrgThreadsState;
  onFollowUp: OnFollowUp;
  /** Whether the node has a chat to send to yet. */
  canSend: boolean;
  /** The entries the server's card holds now (what an Acknowledge may name), or undefined with threads_reply_is_card off. */
  entries: (t: OrgThread) => readonly LegacyEntry[] | undefined;
  /** He acted on these replies of this request: greyed now (useRequestStay.ts); the undo takes it off. */
  press: (e: RequestEntry, names: readonly string[], word: string) => () => void;
}

/** His press, greyed at once (`undo` takes the grey off): the write, and the grey off again when it did not go. */
async function pressed(undo: () => void, write: Promise<boolean>): Promise<boolean> {
  const ok = await write.catch(() => false);
  if (!ok) undo();
  return ok;
}

/** His words sent from a card, as every card sends them (useLeaveCard.ts words). */
const sendWords = (acts: RequestActs, leave: CardLeave, e: RequestEntry, how: 'reply' | 'follow-up', text: string, images?: ImageAttachment[]) =>
  leave.words(how, text, () => (acts.onFollowUp ? acts.onFollowUp(e.t.id, text, images) : Promise.resolve(false)));

/** A decision still waiting on him, as its card's by-line says it. */
const OPEN_DECISION = 'Needs your choice';
const KIND_LABEL: Record<ThreadReply['kind'], string> = { working: 'Working', update: 'Update', answer: 'Answer', ask: OPEN_DECISION };

/** His words, whole: the readable version first when one is stored for them, his own words one click away. */
function HisWords({ e }: { e: RequestEntry }) {
  const readable = readableOf(e);
  const [mine, setMine] = useState(false);
  const msgs = requestMessages(e);
  if (!msgs.length) {
    // A request the node, a cron job or a trigger opened: its first post is its first card.
    return <p className="org-request-from" data-testid="org-request-from">{e.t.opener ? fromLabel(e.t.opener) : 'Opened by the agent'}</p>;
  }
  const words = <div className="org-request-words-whole" data-testid="org-request-his-words">{msgs.map((m) => <Words key={m.id} m={m} t={e.t} />)}</div>;
  if (!readable) return <div className="org-request-words" data-testid="org-request-words">{words}</div>;
  return (
    <div className="org-request-words is-readable" data-testid="org-request-words" data-showing={mine ? 'his' : 'readable'}>
      <div className="org-request-readable-head">
        <span className="org-request-ai-mark">{mine ? 'Your words' : 'Rewritten by AI'}</span>
        <button type="button" className="btn btn-link org-request-link" data-testid="org-request-words-toggle" onClick={() => setMine((v) => !v)}>{mine ? 'Show rewrite' : 'Show my words'}</button>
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

/** A card's attributes: its name and kind, and while it stays after his press, the greyed look every greyed box takes (thread-ack-stay.css). */
function cardData(c: ReplyCard, word: string | undefined, until: number | null): Record<`data-${string}`, string | undefined> {
  return { 'data-name': c.name, 'data-kind': c.kind, ...(word ? { 'data-ack-stay': '', 'data-ack-stay-box': '', ...(until ? { 'data-ack-until': String(until) } : {}) } : {}) };
}

/** What a greyed card says where its keys were: the one label of a greyed card (useAckStay.tsx StayLabel). */
const Stayed = ({ word }: { word: string | undefined }) => <StayLabel on={!!word} scope=".org-request-card" place="start" {...(word ? { word } : {})} />;

function sourceOf(r: ThreadReply) {
  return threadAnswerSource({ text: r.text, at: r.at, ...(r.sid ? { sid: r.sid } : {}), ...(r.host ? { host: r.host } : {}) });
}

function ReplyCardView({ e, c, now, stay, acts, owner, leave, primary }: { e: RequestEntry; c: Extract<ReplyCard, { kind: 'reply' | 'compact' }>; now: number; stay: RequestStay; acts: RequestActs; owner: Task | undefined; leave: CardLeave; primary: boolean }) {
  const [writing, setWriting] = useState(false);
  const [more, setMore] = useState(false);
  const word = stay.word(e.key, namesOf(c));
  // A numbered request names its replies; one before numbers names what the server's card holds (ackPatchOf).
  const reads = e.r.no !== undefined ? namesOf(c) : [...new Set([...namesOf(c), ...readByAck(e.r, c)])];
  const newest = c.kind === 'compact' ? c.replies[c.replies.length - 1]! : c.reply;
  const patch = c.unread && !word ? ackPatchOf(e, namesOf(c), e.r.no !== undefined ? null : ackSeenOf(e, c, acts.entries(e.t))) : null;
  // Its own Acknowledge: a result for him he has not read, on an open thread (thread-card-actions.ts replyAcks).
  const replyAck = !!patch && replyAcks(e.t, { kind: newest.kind, unread: c.unread });
  const label = c.kind === 'compact' ? `${c.name} · ${KIND_LABEL[newest.kind]} · ${c.replies.length} replies folded` : `${c.name} · ${KIND_LABEL[newest.kind]}`;
  const folded = c.kind === 'compact' ? c.replies.slice(0, -1) : c.earlier;
  return (
    <li className={`ask-card org-request-card${c.unread && !word ? ' is-unread' : ''}`} data-testid="org-request-card" {...cardData(c, word, stay.until)}>
      <Answer text={newest.text} at={newest.at} by={label} known={!c.unread || !!word} now={now} testId="org-request-reply" source={sourceOf(newest)} />
      {folded.length > 0 && (
        <div className="org-request-earlier" data-testid={c.kind === 'compact' ? 'org-request-originals' : 'org-request-earlier'}>
          <button type="button" className="btn btn-link org-request-link" data-testid="org-request-earlier-toggle" aria-expanded={more} onClick={() => setMore((v) => !v)}>
            {c.kind === 'compact' ? (more ? 'Hide the originals' : `Show the originals (${folded.length} more)`) : (more ? 'Hide earlier' : `Earlier (${folded.length})`)}
          </button>
          {more && <ol className="org-request-earlier-list">{folded.map((r) => (
            <li key={r.name} data-testid="org-request-earlier-item" data-name={r.name}><span className="org-request-name">{r.name}</span> <AgentText text={r.text} className="org-request-earlier-text" {...sourceOf(r)} /></li>
          ))}</ol>}
        </div>
      )}
      <div className="ask-card-answer org-request-keys">
        <Stayed word={word} />
        {replyAck && <button type="button" className={`btn${primary ? ' btn-primary' : ''}`} data-testid="org-request-ack" onClick={() => void pressed(acts.press(e, reads, ACK_WORD), leave.patch(patch!))}>Acknowledge</button>}
        {acts.canSend && <button type="button" className="btn" data-testid="org-request-reply-key" aria-expanded={writing} onClick={() => setWriting((v) => !v)}>Reply</button>}
      </div>
      {writing && (
        <FollowUp threadId={e.t.id} title={e.t.title} owner={owner} failure={leave.failure} box={{ key: `${e.key}|${c.name}`, name: c.name }}
          onSend={async (text, images) => { const ok = await pressed(acts.press(e, namesOf(c), REPLIED_WORD), sendWords(acts, leave, e, 'reply', text, images)); if (ok) setWriting(false); return ok; }} />
      )}
    </li>
  );
}

const FOLD_LABEL = 'Fold it to one line: it still waits on you';

/**
 * The decision a request asks him: the one card every ask is drawn in (actions/AskCard.tsx
 * AskCardFrame), its choices as rows (the recommended one blue) and its own field, sent as every
 * card's choice is (thread-card-answer.tsx useThreadChoice). Its × folds it to one line, never answers it.
 */
function DecisionCard({ e, c, now, stay, acts, owner }: { e: RequestEntry; c: Extract<ReplyCard, { kind: 'decision' }>; now: number; stay: RequestStay; acts: RequestActs; owner: Task | undefined }) {
  const word = stay.word(e.key, [c.name]);
  const r = c.reply;
  const choice = useThreadChoice(e.t, acts.onFollowUp, acts.state);
  const fold = useAskFold('org-request', `${e.key}|${c.name}`, `${c.name}|${r.askId ?? ''}`);
  // The thread's own choices carry which one is recommended; the reply's stored labels otherwise.
  const live = c.open && e.t.options?.length && (!r.askId || !e.t.askId || r.askId === e.t.askId) ? e.t.options : null;
  const options = live ? live.map((o) => ({ label: o.label, recommended: !!o.recommended })) : (r.options ?? []).map((label) => ({ label, recommended: false }));
  const recommended = options.find((o) => o.recommended)?.label;
  const question = r.ask && r.ask !== r.text ? r.ask : null;
  const answerable = c.open && !word && acts.canSend;
  if (fold.folded) {
    return (
      <li className="org-request-slot">
        <AskFoldLine testId="org-request-decision-folded" showTestId="org-request-decision-show" onShow={fold.show} lead="Waits on you"
          words={<span className={FOLD_WORDS}>{c.name}<span aria-hidden="true">{' · '}</span><AgentText compact inline shortLinks text={question ?? r.text} {...sourceOf(r)} /></span>} />
      </li>
    );
  }
  return (
    <li className="org-request-slot">
      <AskCardFrame testId="org-request-decision" className="org-request-card" data={cardData(c, word, stay.until)}
        onClose={fold.fold} closeLabel={FOLD_LABEL} closeTestId="org-request-decision-close"
        question={<Answer text={r.text} at={r.at} by={`${c.name} · ${c.open ? OPEN_DECISION : 'Decision'}`} known={!c.unread || !!word} now={now} testId="org-request-reply" source={sourceOf(r)} />}
        detail={question ? <AgentText text={question} compact inline className="org-request-question" testId="org-request-question" {...sourceOf(r)} /> : undefined}
        status={c.open ? <ChoiceStatus c={choice} /> : undefined}
        answer={<>
          <Stayed word={word} />
          {(c.open || word) && options.length > 0 && (
            <AskOptions testId="org-request-options" options={options.map((o) => ({ value: o.label, label: o.label }))} {...(recommended ? { recommended } : {})} disabled={!answerable}
              onPick={(label) => void pressed(acts.press(e, [c.name], choseWord(label)), choice.answer(label))} />
          )}
          {answerable && (
            <FollowUp threadId={e.t.id} title={e.t.title} owner={owner} placeholder={DECISION_FIELD} failure={choice.leave.failure} box={{ key: `${e.key}|${c.name}`, name: c.name }}
              onSend={(text, images) => pressed(acts.press(e, [c.name], REPLIED_WORD), sendWords(acts, choice.leave, e, 'reply', text, images))} />
          )}
        </>} />
    </li>
  );
}

function CardView(p: { e: RequestEntry; c: ReplyCard; now: number; stay: RequestStay; acts: RequestActs; owner: Task | undefined; leave: CardLeave; primary: boolean }) {
  return p.c.kind === 'decision' ? <DecisionCard {...p} c={p.c} /> : <ReplyCardView {...p} c={p.c} />;
}

/** A write of his on this thread that did not go, said where its cards are (thread-write-failure.tsx). */
export function ThreadWriteFailure({ t, state }: { t: OrgThread; state: OrgThreadsState }) {
  return <CardWriteFailure failure={useLeaveCard(state, t.id).failure} />;
}

/**
 * One request: who asked and its number, his words whole, its cards in sight, and on the thread page
 * (`page`) its status and the cards he has read folded behind one line.
 */
export function RequestBlock({ e, name, now, stay, acts, owner, page = false }: { e: RequestEntry; name: string; now: number; stay: RequestStay; acts: RequestActs; owner: Task | undefined; page?: boolean }) {
  const { cards, read, holding } = requestCards(e.r, stay.clock(now), stay.kept(e.key));
  const leave = useLeaveCard(acts.state, e.t.id);
  const [readOn, setReadOn] = useState(false);
  const [following, setFollowing] = useState(false);
  const all = ackAllOf(e, cards.filter((c) => !stay.word(e.key, namesOf(c))), acts.entries(e.t));
  const replyable = cards.some((c) => c.kind !== 'decision');
  const no = requestNo(e.r);
  // One blue key per request: "Acknowledge n replies" when there is one, else the first card's Acknowledge.
  const primaryAt = all ? -1 : cards.findIndex((c) => c.kind !== 'decision' && c.unread && !stay.word(e.key, namesOf(c)));
  const card = (c: ReplyCard, i: number, primary: boolean) => <CardView key={c.name} e={e} c={c} now={now} stay={stay} acts={acts} owner={owner} leave={leave} primary={primary && i === primaryAt} />;
  return (
    <section className="org-request" data-testid="org-request" data-key={e.key} data-no={e.r.no ?? ''} data-round={e.r.round} data-status={e.r.status}>
      <header className="org-request-head">
        <span className="org-request-who" data-testid="org-request-who">{askedBy(e, name)}{no ? ` · ${no}` : ''} · {clock(e.r.at, now)}</span>
        {page && <span data-testid="org-request-status" data-status={e.r.status}><NoticeStatus tone={STATUS_TONE[e.r.status]} whole>{REQUEST_GROUP_LABEL[e.r.status]}</NoticeStatus></span>}
        {!replyable && acts.canSend && !e.t.closed && <button type="button" className="btn btn-link org-request-link" data-testid="org-request-follow" aria-expanded={following} onClick={() => setFollowing((v) => !v)}>Follow up</button>}
      </header>
      <HisWords e={e} />
      {following && <FollowUp threadId={e.t.id} title={e.t.title} owner={owner} failure={leave.failure} box={{ key: e.key, name: no ?? e.r.round }} onSend={async (text, images) => { const ok = await sendWords(acts, leave, e, 'follow-up', text, images).catch(() => false); if (ok) setFollowing(false); return ok; }} />}
      {e.r.shared?.length ? <p className="org-request-note" data-testid="org-request-shared">Answered with {e.r.shared.map((s) => `#${s.no} ${s.name}`).join(', ')}</p> : null}
      {cards.length > 0 && <ol className="org-request-cards">{cards.map((c, i) => card(c, i, true))}</ol>}
      {all && <div className="ask-card-answer org-request-foot"><button type="button" className="btn btn-primary" data-testid="org-request-ack-all" onClick={() => void pressed(acts.press(e, all.names, ACK_WORD), leave.patch(all.patch))}>{ackRepliesLabel(all.n)}</button></div>}
      {!cards.length && holding && <p className="org-request-note" data-testid="org-request-holding">{name} said: {holding.text}</p>}
      {!cards.length && !holding && !read.length && e.r.status === 'working' && <p className="org-request-note" data-testid="org-request-no-reply">No reply yet</p>}
      {read.length > 0 && (page || !cards.length) && (
        <div className="org-request-read" data-testid="org-request-read">
          <button type="button" className="btn btn-link org-request-link" data-testid="org-request-read-toggle" aria-expanded={readOn} onClick={() => setReadOn((v) => !v)}>
            {readOn ? 'Hide read replies' : `${read.length} read ${read.length === 1 ? 'reply' : 'replies'} · Show`}
          </button>
          {readOn && <ol className="org-request-cards is-read">{read.map((c, i) => card(c, i, false))}</ol>}
        </div>
      )}
    </section>
  );
}

/** A request's status on the thread page: a dot and its word (NoticeStatus), red only where it needs him. */
const STATUS_TONE: Record<RequestEntry['r']['status'], NoticeTone> = { needs: 'error', fyi: 'muted', working: 'ok', done: 'muted' };

/** A thread's header over its requests of one group: its number and title (opens the thread page), how many of its requests stand elsewhere. */
export function ThreadHeader({ t, elsewhere, onOpen }: { t: OrgThread; elsewhere: number; onOpen: () => void }) {
  const tno = (t as OrgThread & { tno?: number }).tno;
  return (
    <header className="org-request-thread-head">
      <button type="button" className="btn btn-link org-request-thread-title" data-testid="org-request-thread-open" onClick={onOpen}>{tno ? `T${tno} ` : ''}{t.title}</button>
      {elsewhere > 0 && <button type="button" className="btn btn-link org-request-link" data-testid="org-request-elsewhere" onClick={onOpen}>{elsewhere} {elsewhere === 1 ? 'request' : 'requests'} in another group</button>}
    </header>
  );
}
