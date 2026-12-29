/**
 * Step `last_word_id`: a card names the message its words are (OrgThread.last). A write names it since 2026-12-29, as it stores the two; a card
 * written before has the words alone, and every reader found the message by comparing them with each one. This looks once more, and stores the id.
 *
 * It takes the message that says the very words, the one of the same time first; else the newest that holds them: a message they are the store's
 * cut of, or the head of, or a part of. Words no one message holds (`none`: two answers joined for the card, or no message at all) stay without
 * an id and are named, as are the user's own (`his`). A card that names one already is asked whether it still says them (`other_words`: it does not). Pure.
 */
import { headsOf, isRaw, refOf, repliesIn, type Raw } from './thread-one-shape.js';
import { splitEarlier } from './thread-reply-view.js';
import { descriptionOf } from './thread-said.js';
import { norm, standsIn } from './thread-text-stands.js';

const HOW = ['same', 'other_time', 'holds'] as const, STATES = ['named', 'other_words', 'his', 'none'] as const;
/** `how`: the message that says them was found by the same words and time, the same words of another time, or as the one that holds them. */
export interface LastNamed { made: Raw; put?: { reply: string; how: (typeof HOW)[number] }; is?: (typeof STATES)[number]; open: boolean }

/** The agent's messages on a stored card: its first post and every reply, the oldest first. The first post's copy is that post. */
function agentsOn(t: Raw): Raw[] {
  const post = isRaw(t.opener) && t.opener.by !== 'human' ? t.opener as Raw : undefined;
  return [...(post ? [post] : []), ...headsOf(t).flatMap((h) => repliesIn(h as Raw)).filter((r) => r.by !== 'human')].filter((r) => typeof r.id === 'string' && typeof r.text === 'string')
    .sort((a, b) => String(a.filedAt ?? a.at).localeCompare(String(b.filedAt ?? b.at)));
}

export function lastNamed(kept: Raw): LastNamed {
  const open = !kept.closed, words = descriptionOf(kept as never), its = words?.trim() ? agentsOn(kept) : [];
  if (!words?.trim()) return { made: kept, open };
  const head = splitEarlier(words).head || words, holds = (r: Raw): boolean => standsIn(head, r.text as string);
  if (kept.last !== undefined) return { made: kept, open, is: its.some((r) => r.id === kept.last && holds(r)) ? 'named' : 'other_words' };
  if (kept.reply_by === 'human') return { made: kept, open, is: 'his' };
  const same = its.filter((r) => norm(r.text as string) === norm(head)), now = same.filter((r) => r.at === kept.replyAt);
  const one = (now.length ? now : same.length ? same : its.filter(holds)).at(-1);
  if (!one) return { made: kept, open, is: 'none' };
  return { made: { ...kept, last: one.id }, open, put: { reply: refOf(one), how: now.length ? 'same' : same.length ? 'other_time' : 'holds' } };
}

type On = { node: string; thread: string };
/** Cards by what was found: `put`, those given an id, by how; the rest as they are. Each `open` and `closed`; the first of `other_words` and `none` by id. */
export interface LastReport { put: Record<(typeof HOW)[number], Count>; stay: Record<(typeof STATES)[number], Count>; other_words: On[]; none: On[] }
interface Count { open: number; closed: number }

export function lastReportOf<T extends On>(threads: ReadonlyArray<{ at: T; is: { last?: LastNamed } }>): LastReport {
  const its = threads.flatMap(({ at, is }) => (is.last ? [{ at, ...is.last }] : [])), count = (f: (x: LastNamed) => boolean): Count => { const xs = its.filter(f), open = xs.filter((x) => x.open).length; return { open, closed: xs.length - open }; };
  const first = (k: (typeof STATES)[number]): On[] => its.filter((x) => x.is === k).sort((a, b) => Number(b.open) - Number(a.open)).slice(0, 50).map(({ at }) => ({ node: at.node, thread: at.thread }));
  return {
    put: Object.fromEntries(HOW.map((k) => [k, count((x) => x.put?.how === k)])) as LastReport['put'], stay: Object.fromEntries(STATES.map((k) => [k, count((x) => x.is === k)])) as LastReport['stay'],
    other_words: first('other_words'), none: first('none'),
  };
}
