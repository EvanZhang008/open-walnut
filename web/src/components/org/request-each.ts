/**
 * Each Response of a Request is a message with a status and an Acknowledge of its own (2026-12-24, the user, of a card with
 * eleven of them: "I acked some already but they keep showing", "all the status of the message lost"). A piece is what the
 * card draws: a box's own words, or one of the answers beside them (request-more-answers.ts). Here each is matched with the
 * replies the thread stores for it, whose status the server serves (`status5.messages`), so its word is that reply's and its
 * press names exactly that one (thread-requests.ts replyBox). The same reply filed under another question is read with it.
 * Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { sameEnd } from '../../../../src/core/org/one-reply';
import { replyBox, type ThreadReply } from '../../../../src/core/org/thread-requests';
import { isOpenerCopy } from '../../../../src/core/org/thread-message-fields';
import { STATUS5_WORDS, type MessageStatus5, type Status5 } from '../../../../src/core/org/thread-status5';
import { asksNow, endedOf, endedWord, type Ended } from './decision-ended';
import { within } from './request-more-answers';
import { ownPart } from './request-runs';
import { REPLIED_WORD } from './stay-words';
import { flat, type CardBox } from './thread-card-boxes-model';

type Box = CardBox<OrgThreadMessage>;
type Holds = { id: string; req?: number; reqNode?: string; replies?: ThreadReply[] };

export interface Each {
  /** What it says of itself; none: the thread keeps no such reply, or serves no status. */
  status?: MessageStatus5;
  /** A question that waits on him no more: how it ended. */
  ended?: Ended;
  /** What its Acknowledge names: the replies of it he has not read. */
  acks: Array<{ id: string; at: string; words: string }>;
  /** Its own name for a press, read or not: his Undo finds the press by it. */
  own?: { id: string; at: string; words: string };
  /** The one reply it is, as a send from it names it (core/org/box-ref.ts `reply`): none for a question he is asked. */
  reply?: { id: string; at: string };
  /** What he did with it was write back, a short "ok, thanks" too: it says so, not "Acknowledged". */
  replied?: true;
}

export const eachWord = (s: MessageStatus5, ended?: Ended, replied = false): string =>
  (s !== 'acknowledged' ? STATUS5_WORDS[s] : ended ? endedWord(ended) : replied ? REPLIED_WORD : STATUS5_WORDS[s]);

/** The piece `p` of box `b` (its own words, or one beside them) as the thread's replies have it. */
export function eachOf(t: OrgThread, b: Pick<Box, 'messages'>, p: Pick<Box, 'text' | 'at' | 'live'>): Each {
  const served = (t as { status5?: Status5 }).status5?.messages;
  if (!served || p.live || !p.text?.trim()) return { acks: [] };
  const words = ownPart(p.text);
  const mine = new Set(b.messages.map((m) => m.id));
  const holders: Holds[] = [...(t.messages as readonly Holds[]), ...(t.opener ? [{ ...(t.opener as object), id: 'opener' } as Holds] : [])];
  // Every message has a status (2026-12-25, the user: "should every message not have a status?"). Not the question that
  // stands, which its own box asks; the first post's copy keeps its id on the post.
  const idOf = (r: ThreadReply): string | undefined => r.id ?? (isOpenerCopy(r) ? (t.opener as { id?: string } | undefined)?.id : undefined);
  const of = holders.flatMap((m) => (m.replies ?? []).filter((r) => idOf(r) && r.name && !asksNow(r, m.replies!, t)).map((r) => ({ m, r })));
  const says = (r: ThreadReply): boolean => flat(ownPart(r.text)) === flat(words);
  const under = of.filter(({ m }) => mine.has(m.id) || (!mine.size && m.id === 'opener'));
  // By its words first: two answers written at one moment are two messages, and a press on one never reads the other. By the time only where no reply says these words as they stand (cut or rewritten since).
  const said = under.filter(({ r }) => says(r));
  const timed = said.length ? [] : under.filter(({ r }) => r.at === p.at);
  const cut = timed.filter(({ r }) => within(r.text, words) || within(p.text!, ownPart(r.text)));
  const here = said.length ? said : cut.length ? cut : timed;
  const base = here.length ? here : of.filter(({ r }) => says(r) && sameEnd(r.at, p.at));
  // Its copies under other questions, and an older one its words hold whole: drawn nowhere else, so read with it.
  const all = of.filter((x) => base.includes(x) || (base.some((y) => sameEnd(y.r.at, x.r.at)) && says(x.r)) || (mine.has(x.m.id) && x.r.at < p.at && within(p.text!, ownPart(x.r.text))));
  const statuses = base.flatMap(({ r }) => { const s = served[idOf(r)!]; return s && (r.id || s === 'acknowledged') ? [s] : []; });
  const unread = all.filter(({ m, r }) => m.req !== undefined && !!r.id && served[r.id] === 'read');
  // One no reply records (written before replies had ids) goes by what the server says of the message it is under, once that
  // is over. Never the question he is asked now, nor an answer he has not read.
  const unrecorded = !base.length && !holders.some((m) => m.replies?.some((r) => r.kind === 'ask' && says(r) && asksNow(r, m.replies!, t)))
    && !b.messages.some((m) => { const { answer, readAt } = m as OrgThreadMessage & { readAt?: string }; return !!answer && !readAt && flat(ownPart(answer.text)) === flat(words); });
  const over = unrecorded && (mine.size ? [...mine] : ['opener']).every((id) => (t as { status5?: Status5 }).status5?.boxes?.[id] === 'acknowledged');
  const status = unread.length ? 'read' : statuses[0] ?? (over ? 'acknowledged' as const : undefined);
  const name = ({ m, r }: (typeof of)[number]) => ({ id: replyBox({ req: m.req!, ...(m.reqNode ? { node: m.reqNode } : {}), name: r.name }), at: r.at, words: r.text });
  // Named by itself first, then by its copies.
  const own = base.find(({ m }) => m.req !== undefined);
  const acks = [...unread.filter((x) => x === own), ...unread.filter((x) => x !== own)].map(name);
  const ends = status === 'acknowledged' ? base.flatMap(({ r }) => (r.kind === 'ask' ? endedOf(t, idOf(r), r) ?? [] : [])) : [];
  const ended = ends.find((e) => e.how === 'replied') ?? ends[0];
  const replied = status === 'acknowledged' && base.length > 0 && base.every(({ r }) => r.acted?.how === 'reply' || r.acted?.how === 'reaction');
  return { ...(status ? { status } : {}), ...(ended ? { ended } : {}), acks, ...(own ? { own: name(own) } : {}), ...(own?.r.id && own.r.kind !== 'ask' ? { reply: { id: own.r.id, at: own.r.at } } : {}), ...(replied ? { replied } : {}) };
}
