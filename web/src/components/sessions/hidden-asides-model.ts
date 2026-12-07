/**
 * The transcript's lines no chat draws (src/lib/raw-reply.ts HistoryAside), as the lines a chat
 * that shows hidden parts draws beside a row (hidden-asides.tsx, experiment chat_hidden_parts).
 * Pure, so the words have their own test (tests/web/hidden-asides.test.ts).
 */
import type { AsideLineDetail, HistoryAside } from '@/types/session';

/** One drawn line: who wrote the hidden line, its name, a few words after it, and its text when it has one (it opens to it). */
export interface AsideLine {
  /** Its row and its place among that row's asides, as read: the same whatever else is drawn or left out. */
  at?: string;
  who: HistoryAside['who'];
  kind: string;
  label: string;
  detail?: string;
  /** The text the line opens to, one item; none: a plain line. */
  items?: readonly string[];
}

/** The engine's own tags on a line it wrote into the conversation, in words. */
const CLI_LINE_NAMES: Record<string, string> = {
  'task-notification': 'background task notice',
  'local-command-stdout': 'command output',
  'local-command-stderr': 'command output',
  'local-command-caveat': 'command caveat',
  'command-name': 'command',
  'system-reminder': 'system reminder',
};

/**
 * What a state line of the engine is, in a few words: the ones read in real transcripts
 * (2026-12-07, the user: "not sure what are these"). Another one shows by its name alone.
 */
const STATE_LINE_WORDS: Record<string, string> = {
  'api-request': 'one request to the model: its parameters',
  'api-request-blob': 'a copy of a message as it was sent to the model',
  'api-request-shape': 'the system prompt and tools that requests share',
  'last-prompt': "the transcript's newest line by its id, or the last prompt's first words",
  mode: "the session's mode",
  'cost-state': 'cost and token totals so far',
  'tools-used': 'the tools the session has used so far',
  'file-history-snapshot': 'the files kept for undo at this message',
  'file-history-delta': 'a file kept for undo',
  'queue-operation:enqueue': 'a message put in the queue',
  'queue-operation:dequeue': 'a message taken from the queue',
  'queue-operation:remove': 'a message that left the queue: delivered mid-turn, or dropped',
};
const stateLineWords = (name: string): string | undefined =>
  STATE_LINE_WORDS[name] ?? (name.startsWith('attachment:') ? 'an attachment the engine wrote into the transcript' : undefined);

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

/** One state line as the item its fold opens to: its name, what it is, then its own fields. */
function stateLineItem(d: AsideLineDetail): string {
  const words = stateLineWords(d.name);
  const head = `${d.name}${d.count && d.count > 1 ? ` \u00d7${d.count}` : ''}${words ? ` (${words})` : ''}`;
  if (!d.text) return d.size ? `${head}\n[not kept: ${d.size.toLocaleString('en-US')} characters]` : head;
  return d.more ? `${head}\n${d.text}\n[cut: the first ${d.text.length.toLocaleString('en-US')} characters]` : `${head}\n${d.text}`;
}

/**
 * What a count of state lines opens to: each line the parse kept, then how many it only counted.
 * None when the parse kept no line's fields (an older parse, or a host not yet updated): the
 * count stays a plain line.
 */
function stateLineItems(a: HistoryAside): readonly string[] | null {
  if (!a.lines?.length) return null;
  const shown = a.lines.slice(0, STATE_LINES_SHOWN_MAX);
  const rest = (a.count ?? 1) - shown.reduce((n, d) => n + (d.count ?? 1), 0);
  return [...shown.map(stateLineItem), ...(rest > 0 ? [`${plural(rest, 'more line')}: named above, not shown`] : [])];
}

/** One aside as its drawn line. */
export function asideLine(a: HistoryAside): AsideLine {
  const line = (label: string, detail?: string, items: readonly string[] | null | undefined = asideBody(a)): AsideLine => ({ who: a.who, kind: a.kind, label, ...(detail ? { detail } : {}), ...(items ? { items } : {}) });
  if (a.who === 'walnut') {
    if (a.kind === 'note') return line('Walnut: note for the agent only');
    if (a.kind === 'digest-request') return line('Walnut: side chat digest request');
    // Walnut's own request that kept the prompt cache warm (an older Walnut wrote it), and the reply to it.
    if (a.kind === 'cache-warm-up') return line('Walnut: cache warm-up');
    if (a.kind === 'cache-warm-up-reply') return line('Walnut: cache warm-up reply');
    return line(`Walnut: ${a.kind}`);
  }
  // The engine's state lines at this place: named and counted in the text, opening to what each holds.
  if (a.kind === 'lines') return line(`Engine: ${plural(a.count ?? 1, 'state line')}`, a.text, stateLineItems(a));
  // Past the server's cap on one row: counted, not kept.
  if (a.kind === 'more') return line(`Engine: ${plural(a.count ?? 1, 'more line')} not kept`, undefined, null);
  if (a.kind === 'rewound') return line('Engine: rewound branch', plural(a.count ?? 1, 'line'));
  if (a.kind === 'cli-line') {
    const tag = /^<([\w-]+)/.exec(a.text)?.[1];
    return line(`Engine: ${tag ? CLI_LINE_NAMES[tag] ?? `<${tag.slice(0, 40)}> line` : 'line'}`);
  }
  if (a.kind.startsWith('system:')) {
    const sub = a.kind.slice('system:'.length);
    const ms = sub === 'turn_duration' ? numberIn(a.text, 'durationMs') : undefined;
    const hooks = sub === 'stop_hook_summary' ? numberIn(a.text, 'hookCount') : undefined;
    return line(`Engine: ${sub.replace(/_/g, ' ')}`, ms !== undefined ? asideDuration(ms) : hooks !== undefined ? plural(hooks, 'hook') : undefined);
  }
  return line(`Engine: ${a.kind}`);
}

/**
 * The lines to draw at one place, for the rows drawn there in order: before them (`after` false)
 * or after the last one. `engine` false: only Walnut's (Settings > Experimental, "The engine's
 * own lines too"). Each line names its row and its place there (`at`).
 */
export function asideLines(rows: ReadonlyArray<{ id: string; asides: readonly HistoryAside[] }>, opts: { after: boolean; engine: boolean }): AsideLine[] {
  const kept = rows.flatMap(({ id, asides }) => asides.flatMap((a, n) => (
    !!a.after === opts.after && (opts.engine || a.who === 'walnut') ? [{ at: `${id}:${n}`, aside: a }] : [])));
  // The engine's state lines of rows drawn as one (the steps of a run) are one line, counted
  // together: a run of forty steps is not forty lines above it.
  const out: Array<{ at: string; aside: HistoryAside }> = [];
  for (const item of kept) {
    const last = out[out.length - 1];
    if (last && item.aside.kind === 'lines' && last.aside.kind === 'lines') last.aside = joinedStateLines(last.aside, item.aside);
    else out.push({ ...item });
  }
  return out.map(({ at, aside }) => ({ at, ...asideLine(aside) }));
}

/** Two counts of state lines as one: each name once, its counts added, in the order first met. */
function joinedStateLines(a: HistoryAside, b: HistoryAside): HistoryAside {
  const tally = new Map<string, number>();
  for (const part of `${a.text}, ${b.text}`.split(', ')) {
    const m = /^(.*) \u00d7(\d+)$/.exec(part);
    const name = m ? m[1]! : part;
    if (name) tally.set(name, (tally.get(name) ?? 0) + (m ? Number(m[2]) : 1));
  }
  // Their kept lines one after the other; a line written the same as the one before it is counted with it (never one cut short: it may differ past its start).
  const lines: AsideLineDetail[] = [];
  for (const d of [...(a.lines ?? []), ...(b.lines ?? [])]) {
    const last = lines[lines.length - 1];
    if (last && !d.more && !last.more && last.name === d.name && last.text === d.text && last.size === d.size) lines[lines.length - 1] = { ...last, count: (last.count ?? 1) + (d.count ?? 1) };
    else lines.push(d);
  }
  return {
    ...a,
    text: [...tally].map(([name, n]) => (n > 1 ? `${name} \u00d7${n}` : name)).join(', '),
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
