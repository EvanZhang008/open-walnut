/**
 * The two facts a card line gives, in the same few words the user sees for a thread:
 *   state=   where the thread stands: "wip", "snoozed" (it waits on others or for a time) or "done";
 *   needs=   whether this reply wants the user: "you" (to choose, with ask and options, else to read it) or "nothing".
 * Two separate facts make it plain which line raises a card; one word for both would hide that.
 *
 * Left out, needs= is read as what costs the user least if it was forgotten: a done line asks for a read (a press,
 * never an answer that goes unseen), and so do the words of a wip or snoozed one (CardTag `nothing`, core/org/reply-said.ts onlyTold); with
 * no words it asks nothing.
 *
 * The ONE place they meet the six older words, which every reader behind the parser goes on using and an older
 * session goes on writing: a new pair is read as the older word that does the same, an older word as it always was.
 *
 *   wip       working     and with needs="you"       update   (news for the user, the work goes on)
 *   snoozed   waiting     and with needs="you"       update   (marked `aside`: once it is read, the thread is snoozed)
 *   done      answered    and with needs="nothing"   done     (or words=, the user's own word that it is over)
 *   any, with ask or options                         needs    (the user decides)
 * `done` is an older word too, where it meant "nothing for the user": alone it asks for a read, from an older session as well.
 * Pure.
 */
export const LINE_STATES = ['wip', 'snoozed', 'done'] as const;
export type LineState = (typeof LINE_STATES)[number];
/** The two values of needs=. */
export const NEEDS_WORDS = ['you', 'nothing'] as const;
export interface LineFacts { state: string; needs?: string | undefined; /** It carries what only a decision does. */ asks: boolean; /** It quotes the user ending the thread (words=). */ ends: boolean }

/**
 * The older word a line's facts are read as, or what is wrong with them. `said`: CardReadOptions `said`, without which
 * news beside work is an answer (a reader that knows no `update`).
 */
export function olderState({ state, needs, asks, ends }: LineFacts, said: boolean): { state: string } | { error: string } {
  if (needs !== undefined && !(NEEDS_WORDS as readonly string[]).includes(needs)) return { error: `needs is ${NEEDS_WORDS.join(' or ')}, not "${needs}"` };
  const word = (LINE_STATES as readonly string[]).includes(state) ? (state as LineState) : undefined;
  if (asks && needs === 'nothing') return { error: 'a line that asks him something needs him: leave needs="nothing" out' };
  // A decision waits on the user whatever the work does, so its state may be left out.
  if (asks && (needs || word)) return { state: 'needs' };
  if (word === 'done') return { state: needs === 'nothing' || (ends && !needs) ? 'done' : 'answered' };
  if (word) return { state: needs === 'you' ? (said ? 'update' : 'answered') : word === 'wip' ? 'working' : 'waiting' };
  if (needs && !state) return { error: `needs="${needs}" goes with state="wip", "snoozed" or "done": where the thread stands` };
  return { state };
}

/** The older word as a line writes it now: olderState the other way round. */
export const fewWords = (state: string): string =>
  ({ working: 'state="wip"', waiting: 'state="snoozed"', update: 'state="wip" needs="you"', answered: 'state="done"', done: 'state="done" needs="nothing"', needs: 'needs="you"' } as Record<string, string>)[state] ?? `state="${state}"`;

/** The same facts as one word group, for the status question, whose line has no attributes (core/sessions/status-threads.ts). */
export const STATUS_LINE_WORDS = 'wip | snoozed | done | done, nothing for him';
/** The older word a status answer's state is read as; its older words are still taken. Undefined: no state. */
export function statusLineState(raw: string): 'working' | 'waiting' | 'answered' | 'done' | undefined {
  const w = raw.trim().toLowerCase().replace(/^[*_`"']+|[*_`"'.]+$/g, '');
  const at = (...words: string[]) => words.some((x) => w.startsWith(x));
  if (at('wip', 'working')) return 'working';
  if (at('snoozed', 'waiting')) return 'waiting';
  if (at('answered')) return 'answered';
  return at('done') ? (/\bnothing\b/.test(w) ? 'done' : 'answered') : undefined;
}
/** A stored state as the status question lists it. */
export const listedState = (state: string): string =>
  ({ working: 'wip', pending: 'snoozed', waiting: 'snoozed', answered: 'done' } as Record<string, string>)[state] ?? state;
