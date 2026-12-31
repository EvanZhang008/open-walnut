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

/**
 * What a card line got wrong and was read without (card-tag.ts CardRead `left`), each wrong part of one kind in ONE table. A kind
 * says whether he misses something by its loss: the session is told once (core/org/reply-card-told.ts refusal.part), and for a
 * part he needs it is asked for that part alone, in the one call that adds it to what is stored, never the words again. A part
 * he needs that no call can add afterwards is no kind here: that line holds the turn (card-tag.ts returns an error for it).
 * A new wrong part must take a kind from this table (tests/lib/card-line-parts-guard.test.ts).
 */
/** What he misses with the part gone, and the one call that adds only it (`T`: the line's thread). */
export interface PartNeed { misses: string; call: (thread: string) => string }

const update = (thread: string, rest: string): string => `thread_update {"id":"${thread}",${rest}}`;

/** Every kind of wrong part: `null` when nothing he needs went with it. */
export const LINE_PARTS = {
  /** An attribute no card line has, like no needed one. */
  stray: null,
  /** An attribute named twice: the first is read. */
  twice: null,
  /** A state none of the four, or two of them: read as wip, never done by a guess, which he would take for work going on. */
  state: { misses: 'It reads as wip', call: (t) => update(t, '"state":"<wip, snoozed or done>"') },
  /** The same beside a decision: the decision is read, and its state is no other. */
  stateBeside: null,
  /** needs= of another word beside a state that can be read. */
  needsWord: null,
  /** ask= or options= with no needs="you": read as a decision. */
  asDecision: null,
  /** A wait's time that is no time, or one beside no snooze. */
  until: null,
  /** seen= or covers= other than "yes". */
  yesOnly: null,
  /** kind=, why= or decision= with no decision. */
  needsOnly: null,
  /** An id in decision= or supersedes= that is none. */
  decisionId: null,
  /** Other attributes beside a merge: the merge is read. */
  besideMerge: null,
  /** A typed-wrong options=: his decision has no buttons. */
  options: { misses: 'His decision has no choices', call: (t) => update(t, '"options":[{"label":"<your pick>","recommended":true},{"label":"<other>"}]') },
  /** A typed-wrong ask=: the decision asks its latest= line. */
  ask: { misses: 'His question is not the one you meant', call: (t) => update(t, '"ask":"<the question>"') },
  /** A typed-wrong needs=: he is asked nothing. */
  needs: { misses: 'He is asked nothing', call: (t) => update(t, '"needs":"you","ask":"<the question>","options":[{"label":"<your pick>","recommended":true}],"user_kind":"<kind>","user_kind_why":"<why>"') },
  /** A typed-wrong words=: his ask to close it is not done. */
  words: { misses: 'His ask to close it is not done', call: (t) => update(t, '"close":"acked","user_words":"<his words, exactly>"') },
  /** merge= naming no other open thread: nothing was merged. */
  merge: { misses: 'Nothing was merged', call: (t) => update(t, '"merge_into":"<th-... it goes into>","left_open":"<what is still open, or none>"') },
  /** under= naming no other open thread, or beside apart=: it stands on its own. */
  under: { misses: 'It is not under the thread you meant', call: (t) => update(t, '"branch_of":"<th-... it goes under>"') },
} as const satisfies Record<string, PartNeed | null>;

export type PartKind = keyof typeof LINE_PARTS;

/** One wrong part of a line: its kind and why, in the session's words. */
export interface LeftPart { kind: PartKind; why: string }

/** The needed kind an unknown attribute was most likely typed for (one letter off), else `stray`. `ask` and `options` count only on a decision (settledKind). Pure. */
export function strayKind(name: string): PartKind {
  let best: PartKind = 'stray', most = 2;
  for (const k of Object.keys(LINE_PARTS) as PartKind[]) {
    if (LINE_PARTS[k] === null) continue;
    const d = distance(name.toLowerCase(), k);
    if (d < most) { best = k; most = d; }
  }
  return best;
}

/** Edits between two short names (Levenshtein). Pure. */
function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length]!;
}

/** A part's kind once the line is read: a state beside a decision is nothing he misses, and a typed-wrong ask= or options= counts only on one. Pure. */
export function settledKind(kind: PartKind, decision: boolean): PartKind {
  if (kind === 'state' && decision) return 'stateBeside';
  if ((kind === 'ask' || kind === 'options') && !decision) return 'stray';
  return kind;
}
