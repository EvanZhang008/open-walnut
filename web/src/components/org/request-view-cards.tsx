/**
 * One request on the new Threads screen (experiment threads_request_view) and the cards under it
 * (request-view-model.ts). His request is NOT a card: his words, whole, with their pictures, and the
 * readable version beside them when one is stored for these words (the user, 2026-12-08: "my question
 * can be long and has picture"). The cards are the node's replies, each named (A1, A2, B1) with its
 * own Acknowledge and Reply; a decision is one card with its choices and its field. A card he acted
 * on greys in place under an overlay saying what he did (useRequestStay.ts), and stays till the stay ends.
 */
import { useState, type ReactNode } from 'react';
import type { Task } from '@open-walnut/core';
import type { ImageAttachment } from '@/api/chat';
import type { OrgThread } from '@/api/org-threads';
import { AgentText } from '@/components/common/AgentText';
import { Answer, Words, clock } from './thread-card-text';
import { FollowUp } from './thread-card-answer';
import { threadAnswerSource, THREAD_WORDS_SOURCE } from './thread-text-source';
import { fromLabel } from './thread-reply-entries';
import { DECISION_FIELD } from './thread-decision-words';
import { AskOptions } from './OrgInlineAnswer';
import { ackAllOf, ackPatchOf, ackSeenOf, askedBy, namesOf, readableOf, readByAck, requestCards, requestMessages, requestNo, REQUEST_GROUP_LABEL, type AckPatch, type LegacyEntry, type ReplyCard, type RequestEntry } from './request-view-model';
import type { RequestStay } from './useRequestStay';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';

/** What a card's controls do: the view (OrgRequestView.tsx) sends them and greys the card. */
export interface RequestActs {
  ack: (e: RequestEntry, patch: AckPatch, names: string[]) => void;
  choose: (e: RequestEntry, name: string, label: string) => Promise<boolean>;
  reply: (e: RequestEntry, names: string[], text: string, images?: ImageAttachment[]) => Promise<boolean>;
  /** Whether the node has a chat to send to yet. */
  canSend: boolean;
  /** The entries the server's card holds now (what an Acknowledge may name), or undefined with threads_reply_is_card off. */
  entries: (t: OrgThread) => readonly LegacyEntry[] | undefined;
}

const KIND_LABEL: Record<ThreadReply['kind'], string> = { working: 'Working', update: 'Update', answer: 'Answer', ask: 'Needs your choice' };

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

/** A card, greyed under its overlay while it stays after his press. */
function CardFrame({ c, word, until, children, testId = 'org-request-card' }: { c: ReplyCard; word: string | undefined; until: number | null; children: ReactNode; testId?: string }) {
  return (
    <li className={`ask-card org-request-card${word ? ' is-stay' : ''}${c.unread && !word ? ' is-unread' : ''}`} data-testid={testId} data-name={c.name} data-kind={c.kind}
      {...(word ? { 'data-ack-stay': '', ...(until ? { 'data-ack-until': String(until) } : {}) } : {})}>
      {children}
      {/* His press greys the card where it is, its height kept: an overlay says what he did (no motion away). */}
      {word && <span className="org-request-stay-label" role="status" data-testid="org-request-stay-label">{word}</span>}
    </li>
  );
}

function sourceOf(r: ThreadReply) {
  return threadAnswerSource({ text: r.text, at: r.at, ...(r.sid ? { sid: r.sid } : {}), ...(r.host ? { host: r.host } : {}) });
}

/** The box his Reply on a card opens: a new round of the same thread. */
function ReplyBox({ e, c, owner, acts, onDone }: { e: RequestEntry; c: ReplyCard; owner: Task | undefined; acts: RequestActs; onDone: () => void }) {
  return (
    <FollowUp threadId={e.t.id} title={e.t.title} owner={owner} box={{ key: `${e.key}|${c.name}`, name: c.name }}
      onSend={async (text, images) => { const ok = await acts.reply(e, namesOf(c), text, images); if (ok) onDone(); return ok; }} />
  );
}

function ReplyCardView({ e, c, name, now, stay, acts, owner, primary }: { e: RequestEntry; c: Extract<ReplyCard, { kind: 'reply' | 'compact' }>; name: string; now: number; stay: RequestStay; acts: RequestActs; owner: Task | undefined; primary: boolean }) {
  const [writing, setWriting] = useState(false);
  const [more, setMore] = useState(false);
  const word = stay.word(e.key, namesOf(c));
  // A numbered request names its replies; one before numbers names what the server's card holds (ackPatchOf).
  const reads = e.r.no !== undefined ? namesOf(c) : [...new Set([...namesOf(c), ...readByAck(e.r, c)])];
  const patch = c.unread && !word ? ackPatchOf(e, namesOf(c), e.r.no !== undefined ? null : ackSeenOf(e, c, acts.entries(e.t))) : null;
  const newest = c.kind === 'compact' ? c.replies[c.replies.length - 1]! : c.reply;
  const label = c.kind === 'compact' ? `${c.name} · ${KIND_LABEL[newest.kind]} · ${c.replies.length} replies folded` : `${c.name} · ${KIND_LABEL[c.reply.kind]}`;
  const folded = c.kind === 'compact' ? c.replies.slice(0, -1) : c.earlier;
  return (
    <CardFrame c={c} word={word} until={stay.until}>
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
        {patch && <button type="button" className={`btn${primary ? ' btn-primary' : ''}`} data-testid="org-request-ack" disabled={!!word}
          onClick={() => acts.ack(e, patch, reads)}>Acknowledge</button>}
        {acts.canSend && <button type="button" className="btn" data-testid="org-request-reply-key" aria-expanded={writing} onClick={() => setWriting((v) => !v)}>Reply</button>}
      </div>
      {writing && <ReplyBox e={e} c={c} owner={owner} acts={acts} onDone={() => setWriting(false)} />}
    </CardFrame>
  );
}

/** The decision a request asks him: one card, its choices as rows (the recommended one blue), then its own field. */
function DecisionCard({ e, c, now, stay, acts, owner }: { e: RequestEntry; c: Extract<ReplyCard, { kind: 'decision' }>; now: number; stay: RequestStay; acts: RequestActs; owner: Task | undefined }) {
  const word = stay.word(e.key, [c.name]);
  const [busy, setBusy] = useState(false);
  const r = c.reply;
  // The thread's own choices carry which one is recommended; the reply's stored labels otherwise.
  const live = c.open && e.t.options?.length && (!r.askId || !e.t.askId || r.askId === e.t.askId) ? e.t.options : null;
  const options = live ? live.map((o) => ({ label: o.label, recommended: !!o.recommended })) : (r.options ?? []).map((label) => ({ label, recommended: false }));
  const recommended = options.find((o) => o.recommended)?.label;
  const question = r.ask && r.ask !== r.text ? r.ask : null;
  const answerable = c.open && !word && acts.canSend;
  return (
    <CardFrame c={c} word={word} until={stay.until} testId="org-request-decision">
      <Answer text={r.text} at={r.at} by={`${c.name} · ${c.open ? KIND_LABEL.ask : 'Decision'}`} known={!c.unread || !!word} now={now} testId="org-request-reply" source={sourceOf(r)} />
      {question && <p className="org-request-question" data-testid="org-request-question">{question}</p>}
      {(c.open || word) && options.length > 0 && (
        <div className="ask-card-answer">
          <AskOptions testId="org-request-options" options={options.map((o) => ({ value: o.label, label: o.label }))} {...(recommended ? { recommended } : {})} disabled={!answerable || busy}
            onPick={(label) => { setBusy(true); void acts.choose(e, c.name, label).finally(() => setBusy(false)); }} />
        </div>
      )}
      {answerable && (
        <FollowUp threadId={e.t.id} title={e.t.title} owner={owner} placeholder={DECISION_FIELD} box={{ key: `${e.key}|${c.name}`, name: c.name }}
          onSend={(text, images) => acts.reply(e, [c.name], text, images)} />
      )}
    </CardFrame>
  );
}

function CardView(p: { e: RequestEntry; c: ReplyCard; name: string; now: number; stay: RequestStay; acts: RequestActs; owner: Task | undefined; primary: boolean }) {
  return p.c.kind === 'decision' ? <DecisionCard {...p} c={p.c} /> : <ReplyCardView {...p} c={p.c} />;
}

/**
 * One request: who asked and its number, his words whole, its cards in sight, and on the thread page
 * (`page`) its status and the cards he has read folded behind one line.
 */
export function RequestBlock({ e, name, now, stay, acts, owner, page = false }: { e: RequestEntry; name: string; now: number; stay: RequestStay; acts: RequestActs; owner: Task | undefined; page?: boolean }) {
  const { cards, read, holding } = requestCards(e.r, stay.clock(now), stay.kept(e.key));
  const [readOn, setReadOn] = useState(false);
  const [following, setFollowing] = useState(false);
  const all = ackAllOf(e, cards.filter((c) => !stay.word(e.key, namesOf(c))), acts.entries(e.t));
  const replyable = cards.some((c) => c.kind !== 'decision');
  const no = requestNo(e.r);
  // One blue key per request: "Acknowledge n replies" when there is one, else the first card's Acknowledge.
  const primaryAt = all ? -1 : cards.findIndex((c) => c.kind !== 'decision' && c.unread && !stay.word(e.key, namesOf(c)));
  return (
    <section className="org-request" data-testid="org-request" data-key={e.key} data-no={e.r.no ?? ''} data-round={e.r.round} data-status={e.r.status}>
      <header className="org-request-head">
        <span className="org-request-who" data-testid="org-request-who">{askedBy(e, name)}{no ? ` · ${no}` : ''} · {clock(e.r.at, now)}</span>
        {page && <span className={`org-request-status is-${e.r.status}`} data-testid="org-request-status">{REQUEST_GROUP_LABEL[e.r.status]}</span>}
        {!replyable && acts.canSend && !e.t.closed && <button type="button" className="btn btn-link org-request-link" data-testid="org-request-follow" aria-expanded={following} onClick={() => setFollowing((v) => !v)}>Follow up</button>}
      </header>
      <HisWords e={e} />
      {following && <FollowUp threadId={e.t.id} title={e.t.title} owner={owner} box={{ key: e.key, name: no ?? e.r.round }} onSend={async (text, images) => { const ok = await acts.reply(e, [], text, images); if (ok) setFollowing(false); return ok; }} />}
      {e.r.shared?.length ? <p className="org-request-note" data-testid="org-request-shared">Answered with {e.r.shared.map((s) => `#${s.no} ${s.name}`).join(', ')}</p> : null}
      {cards.length > 0 && <ol className="org-request-cards">{cards.map((c, i) => <CardView key={c.name} e={e} c={c} name={name} now={now} stay={stay} acts={acts} owner={owner} primary={i === primaryAt} />)}</ol>}
      {all && <div className="ask-card-answer org-request-foot"><button type="button" className="btn btn-primary" data-testid="org-request-ack-all" onClick={() => acts.ack(e, all.patch, all.names)}>Acknowledge {all.n} replies</button></div>}
      {!cards.length && holding && <p className="org-request-note" data-testid="org-request-holding">{name} said: {holding.text}</p>}
      {!cards.length && !holding && !read.length && e.r.status === 'working' && <p className="org-request-note" data-testid="org-request-no-reply">No reply yet</p>}
      {read.length > 0 && (page || !cards.length) && (
        <div className="org-request-read" data-testid="org-request-read">
          <button type="button" className="btn btn-link org-request-link" data-testid="org-request-read-toggle" aria-expanded={readOn} onClick={() => setReadOn((v) => !v)}>
            {readOn ? 'Hide read replies' : `${read.length} read ${read.length === 1 ? 'reply' : 'replies'} · Show`}
          </button>
          {readOn && <ol className="org-request-cards is-read">{read.map((c) => <CardView key={c.name} e={e} c={c} name={name} now={now} stay={stay} acts={acts} owner={owner} primary={false} />)}</ol>}
        </div>
      )}
    </section>
  );
}

/** A thread's header over its requests of one group: its number and title (opens the thread page), how many of its requests stand elsewhere. */
export function ThreadHeader({ t, elsewhere, onOpen }: { t: OrgThread; elsewhere: number; onOpen: () => void }) {
  const tno = (t as OrgThread & { tno?: number }).tno;
  return (
    <header className="org-request-thread-head">
      <button type="button" className="org-request-thread-title" data-testid="org-request-thread-open" onClick={onOpen}>{tno ? `T${tno} ` : ''}{t.title}</button>
      {elsewhere > 0 && <button type="button" className="btn btn-link org-request-link" data-testid="org-request-elsewhere" onClick={onOpen}>{elsewhere} {elsewhere === 1 ? 'request' : 'requests'} in another group</button>}
    </header>
  );
}
