/**
 * The transcript's lines no chat draws (src/lib/raw-reply.ts HistoryAside), as the lines a chat
 * that shows hidden parts draws beside a row (hidden-asides.tsx, experiment chat_hidden_parts).
 * Pure, so the words have their own test (tests/web/hidden-asides.test.ts).
 */
import type { AsideLineDetail, HistoryAside } from '@/types/session';
import { REACH_ORDER, REACH_WORDS, asideReach, stateLineReach, type ModelReach } from './hidden-line-reach';
import { WALNUT_NAME, asideAbout, cliLineWords, isRunnerLine, isRunnerSubtype, linesAboutWithRunner, stateLineWords } from './hidden-line-words';

/**
 * One line of a fold with a head of its own: its name, what it is in a sentence (said once per
 * kind in a fold: the first of its name), then its text as written.
 */
export interface AsideItem { name: string; words?: string; text?: string; /** Whether the model sees this line: it is drawn in its group's colour. */ reach?: ModelReach }

/** The heading of one group in a fold of bookkeeping lines: whether the model sees the lines under it, and how many they are. */
export interface AsideHeading { heading: string; reach: ModelReach }

/** What a fold opens to, one after the other: a text as written, a line with a head of its own, a group's heading. */
export type AsideEntry = string | AsideItem | AsideHeading;

/** A few words after a line's name; `reach`: they are about lines of that one group, and are drawn in its colour. */
export interface AsidePart { text: string; reach?: ModelReach }

/**
 * One drawn line: who wrote the hidden line (in its label: the session's engine by name, or
 * Walnut), its name, a few words after it, and its text when it has one (it opens to it).
 */
export interface AsideLine {
  /** Its row and its place among that row's asides, as read: the same whatever else is drawn or left out. */
  at?: string;
  who: HistoryAside['who'];
  kind: string;
  label: string;
  detail?: string;
  /** The detail of a count of bookkeeping lines, group by group, so each group's names take its colour. */
  detailParts?: readonly AsidePart[];
  /** What it is and who wrote it, in one sentence: said first in what the line opens to. */
  about?: string;
  /** What the line opens to; none: a plain line. */
  items?: readonly AsideEntry[];
  /**
   * Whether the model sees it (hidden-line-reach.ts), which is also its colour. Of a count of
   * bookkeeping lines: the one answer all its lines share; none when they differ (its text and its
   * groups say it of each).
   */
  reach?: ModelReach;
}

/** A fold of state lines opens to at most this many; the rest are counted. */
export const STATE_LINES_SHOWN_MAX = 60;

/** 136000 -> "2m 16s"; under a minute "16s"; under a second "0.4s". */
export function asideDuration(ms: number): string {
  if (ms < 1000) return `${(ms / 1000).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** A number field of a system line's own JSON (the text may be cut, so it is read by its key). */
const numberIn = (text: string, key: string): number | undefined => {
  const m = new RegExp(`"${key}":(\\d+)`).exec(text);
  return m ? Number(m[1]) : undefined;
};

const plural = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

/** A text with a last line saying how much of it was kept when it was cut. */
const withCutNote = (text: string, cut: number | undefined): string =>
  (cut && cut > text.length ? `${text}\n[cut: the first ${text.length.toLocaleString('en-US')} of ${cut.toLocaleString('en-US')} characters]` : text);

/** The text an aside opens to: its own. */
function asideBody(a: HistoryAside): readonly string[] | undefined {
  return a.text ? [withCutNote(a.text, a.cut)] : undefined;
}

/** One state line as the item its fold opens to: its name, what it is (`words`: none for a kind already said), then its own fields. */
function stateLineItem(d: AsideLineDetail, words: string | undefined, reach: ModelReach): AsideItem {
  const head = { name: `${d.name}${d.count && d.count > 1 ? ` \u00d7${d.count}` : ''}`, ...(words ? { words } : {}), reach };
  if (!d.text) return d.size ? { ...head, text: `[not kept: ${d.size.toLocaleString('en-US')} characters]` } : head;
  return { ...head, text: d.more ? `${d.text}\n[cut: the first ${d.text.length.toLocaleString('en-US')} characters]` : d.text };
}

/** A count of state lines as its names and how many of each ("mode \u00d72, last-prompt"), in the order first met. */
function tallyOf(text: string): Map<string, number> {
  const tally = new Map<string, number>();
  for (const part of text.split(', ')) {
    const m = /^(.*) \u00d7(\d+)$/.exec(part);
    const name = m ? m[1]! : part;
    if (name) tally.set(name, (tally.get(name) ?? 0) + (m ? Number(m[2]) : 1));
  }
  return tally;
}
const tallyText = (tally: Iterable<[string, number]>): string => [...tally].map(([name, n]) => (n > 1 ? `${name} \u00d7${n}` : name)).join(', ');

/** The lines of a count in groups by whether the model sees them: each group's names and how many of each. */
type ReachGroups = Map<ModelReach, Map<string, number>>;
const groupCount = (group: Map<string, number> | undefined): number => [...(group?.values() ?? [])].reduce((n, c) => n + c, 0);

/**
 * A count of state lines, grouped. A line the parse kept is told by its own fields (a hook's
 * output is sent or not by the moment its hook ran), one it only counted by its name.
 */
function stateLinesByReach(a: HistoryAside): ReachGroups {
  const kept = new Map<string, AsideLineDetail[]>();
  for (const d of a.lines ?? []) kept.set(d.name, [...(kept.get(d.name) ?? []), d]);
  const groups: ReachGroups = new Map();
  const add = (reach: ModelReach, name: string, n: number) => {
    const group = groups.get(reach) ?? new Map<string, number>();
    groups.set(reach, group.set(name, (group.get(name) ?? 0) + n));
  };
  for (const [name, n] of tallyOf(a.text)) {
    let left = n;
    for (const d of kept.get(name) ?? []) {
      const count = Math.min(d.count ?? 1, left);
      if (count > 0) add(stateLineReach(name, d.text), name, count);
      left -= count;
    }
    if (left > 0) add(stateLineReach(name), name, left);
  }
  return groups;
}

/**
 * The text after a count of state lines. How many of them the model sees stands first: a narrow
 * chat cuts this text short, and the count is what a reader looks for (2026-12-18, a column
 * 440 px wide showed "seen by the model: attachme..."). Then the names, group by group.
 */
function stateLinesParts(groups: ReachGroups): AsidePart[] {
  if (!groups.size) return [];
  const unknown = groupCount(groups.get('unknown'));
  const sees = `model sees ${groupCount(groups.get('seen')) || 'none'}${unknown ? `, ${unknown} not known` : ''}`;
  return [{ text: sees }, ...REACH_ORDER.flatMap((reach) => { const group = groups.get(reach); return group ? [{ text: `${REACH_WORDS[reach].short}: ${tallyText(group)}`, reach }] : []; })];
}

/** Parts as one text, the way a line with no fold and a hover say them. */
export const partsText = (parts: readonly AsidePart[]): string => parts.map((p) => p.text).join(' \u00b7 ');

/**
 * What a count of state lines opens to: each line the parse kept, under the heading of its group
 * (the lines the model sees, then the ones it does not, then the ones not known), then how many
 * it only counted. A heading counts its whole group, and says how many of them are shown when
 * not all are. None when the parse kept no line's fields (an older parse, or a host not yet
 * updated): the count stays a plain line.
 */
function stateLineItems(a: HistoryAside, engine: string, groups: ReachGroups): readonly AsideEntry[] | null {
  if (!a.lines?.length) return null;
  const shown = a.lines.slice(0, STATE_LINES_SHOWN_MAX);
  const rest = (a.count ?? 1) - shown.reduce((n, d) => n + (d.count ?? 1), 0);
  // What a kind is, is said on its first line here: fifty-five of one kind are not fifty-five sentences.
  const said = new Set<string>();
  const wordsOnce = (d: AsideLineDetail): string | undefined => {
    const words = stateLineWords(d.name, engine, d.text);
    if (said.has(words)) return undefined;
    said.add(words);
    return words;
  };
  const grouped = REACH_ORDER.flatMap((reach): AsideEntry[] => {
    const lines = shown.filter((d) => stateLineReach(d.name, d.text) === reach);
    if (!lines.length) return [];
    const here = lines.reduce((n, d) => n + (d.count ?? 1), 0);
    const all = groupCount(groups.get(reach));
    return [{ heading: `${REACH_WORDS[reach].heading} (${all > here ? `${all}, ${here} shown` : here})`, reach }, ...lines.map((d) => stateLineItem(d, wordsOnce(d), reach))];
  });
  return [...grouped, ...(rest > 0 ? [`${plural(rest, 'more line')}, in the groups named above`] : [])];
}

/**
 * One aside as its drawn line. `engine`: the session's engine as the chat names it ("Claude
 * Code"): the engine's own lines are labelled with it, Walnut's with "Walnut", so no line leaves
 * its writer to be guessed.
 */
export function asideLine(a: HistoryAside, engine: string): AsideLine {
  // A system line of Walnut's own session runner reaches here among the engine's: it is named Walnut's.
  const by = a.who === 'walnut' || (a.kind.startsWith('system:') && isRunnerSubtype(a.kind.slice('system:'.length))) ? WALNUT_NAME : engine;
  const line = (name: string, detail?: string, items: readonly AsideEntry[] | null | undefined = asideBody(a), about = asideAbout(a.who, a.kind, engine), reach = asideReach(a)): AsideLine => ({
    who: a.who, kind: a.kind, label: `${by}: ${name}`, ...(detail ? { detail } : {}), ...(items ? { about, items } : {}), ...(reach ? { reach } : {}),
  });
  if (a.who === 'walnut') {
    if (a.kind === 'note') return line('note for the agent only');
    if (a.kind === 'digest-request') return line('side chat digest request');
    // Walnut's own request that kept the prompt cache warm (an older Walnut wrote it), and the reply to it.
    if (a.kind === 'cache-warm-up') return line('cache warm-up');
    if (a.kind === 'cache-warm-up-reply') return line("cache warm-up, the model's reply");
    return line(a.kind);
  }
  // The engine's bookkeeping lines at this place: named and counted in the text, opening to what each holds.
  if (a.kind === 'lines') {
    const runner = a.lines?.some((d) => isRunnerLine(d.name, d.text));
    const groups = stateLinesByReach(a);
    const parts = stateLinesParts(groups);
    // Lines that all share one answer are one colour; the line of a mixed count keeps the hidden colour and its groups take theirs.
    const shared = groups.size === 1 ? [...groups.keys()][0] : undefined;
    return { ...line(plural(a.count ?? 1, 'bookkeeping line'), partsText(parts), stateLineItems(a, engine, groups), runner ? linesAboutWithRunner(engine) : undefined, shared), ...(parts.length ? { detailParts: parts } : {}) };
  }
  // Past the server's cap on one row: counted, not kept.
  if (a.kind === 'more') return line(`${plural(a.count ?? 1, 'more line')} not kept`, undefined, null);
  if (a.kind === 'rewound') return line('rewound branch', plural(a.count ?? 1, 'line'));
  if (a.kind === 'cli-line') {
    const words = cliLineWords(/^<([\w-]+)/.exec(a.text)?.[1], engine);
    return line(words.name, undefined, asideBody(a), words.about);
  }
  if (a.kind.startsWith('system:')) {
    const sub = a.kind.slice('system:'.length);
    const ms = sub === 'turn_duration' ? numberIn(a.text, 'durationMs') : undefined;
    const hooks = sub === 'stop_hook_summary' ? numberIn(a.text, 'hookCount') : undefined;
    return line(sub.replace(/_/g, ' '), ms !== undefined ? asideDuration(ms) : hooks !== undefined ? plural(hooks, 'hook') : undefined);
  }
  return line(a.kind);
}

/**
 * A count of state lines without the ones the model does not see: its names, its count and its
 * kept lines, of the other groups alone. Null when it holds no other line.
 */
function seenStateLines(a: HistoryAside): HistoryAside | null {
  const groups = stateLinesByReach(a);
  if (!groups.has('unseen')) return a;
  const tally = new Map<string, number>();
  for (const [reach, group] of groups) if (reach !== 'unseen') for (const [name, n] of group) tally.set(name, (tally.get(name) ?? 0) + n);
  const count = groupCount(tally);
  if (!count) return null;
  const lines = a.lines?.filter((d) => stateLineReach(d.name, d.text) !== 'unseen');
  return { ...a, text: tallyText(tally), count, lines: lines?.length ? lines : undefined };
}

/**
 * The lines to draw at one place, for the rows drawn there in order: before them (`after` false)
 * or after the last one. `engine` false: only Walnut's (Settings > Experimental, "The engine's
 * own lines too"); `unseen` false: none the model does not see (the switch under that one;
 * 2026-12-21, the user: "a sub option to turn the modelnot see one hideen"), so a count of
 * bookkeeping lines counts the others alone and is left out when it holds no other;
 * `engineName`: the session's engine as the chat names it. Each line names its row and its place
 * there (`at`).
 */
export function asideLines(rows: ReadonlyArray<{ id: string; asides: readonly HistoryAside[] }>, opts: { after: boolean; engine: boolean; unseen?: boolean; engineName: string }): AsideLine[] {
  const unseen = opts.unseen ?? true;
  const kept = rows.flatMap(({ id, asides }) => asides.flatMap((a, n) => (
    !!a.after === opts.after && (opts.engine || a.who === 'walnut') && (unseen || asideReach(a) !== 'unseen') ? [{ at: `${id}:${n}`, aside: a }] : [])));
  // The engine's state lines of rows drawn as one (the steps of a run) are one line, counted
  // together: a run of forty steps is not forty lines above it.
  const out: Array<{ at: string; aside: HistoryAside }> = [];
  for (const item of kept) {
    const last = out[out.length - 1];
    if (last && item.aside.kind === 'lines' && last.aside.kind === 'lines') last.aside = joinedStateLines(last.aside, item.aside);
    else out.push({ ...item });
  }
  return out.flatMap(({ at, aside }) => {
    const shown = unseen || aside.kind !== 'lines' ? aside : seenStateLines(aside);
    return shown ? [{ at, ...asideLine(shown, opts.engineName) }] : [];
  });
}

/** Two counts of state lines as one: each name once, its counts added, in the order first met. */
function joinedStateLines(a: HistoryAside, b: HistoryAside): HistoryAside {
  const tally = tallyOf(`${a.text}, ${b.text}`);
  // Their kept lines one after the other; a line written the same as the one before it is counted with it (never one cut short: it may differ past its start).
  const lines: AsideLineDetail[] = [];
  for (const d of [...(a.lines ?? []), ...(b.lines ?? [])]) {
    const last = lines[lines.length - 1];
    if (last && !d.more && !last.more && last.name === d.name && last.text === d.text && last.size === d.size) lines[lines.length - 1] = { ...last, count: (last.count ?? 1) + (d.count ?? 1) };
    else lines.push(d);
  }
  return {
    ...a,
    text: tallyText(tally),
    count: (a.count ?? 1) + (b.count ?? 1),
    ...(lines.length ? { lines } : {}),
  };
}

/**
 * Where a reply sent back for its language stands among the lines before its rewrite: right
 * before the note that sent it back (the first note for the agent alone), after what the engine
 * wrote before that reply; first when no such note is drawn.
 */
export function sentBackPlace(lines: readonly AsideLine[]): number {
  const note = lines.findIndex((l) => l.who === 'walnut' && l.kind === 'note');
  return note < 0 ? 0 : note;
}
