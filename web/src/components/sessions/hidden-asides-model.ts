/**
 * The transcript's lines no chat draws (src/lib/raw-reply.ts HistoryAside), as the lines a chat
 * that shows hidden parts draws beside a row (hidden-asides.tsx, experiment chat_hidden_parts).
 * Pure, so the words have their own test (tests/web/hidden-asides.test.ts).
 */
import type { HistoryAside } from '@/types/session';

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

/** The text an aside opens to: its own, with a last line saying how much of it was kept when it was cut. */
function asideBody(a: HistoryAside): readonly string[] | undefined {
  if (!a.text) return undefined;
  return [a.cut && a.cut > a.text.length ? `${a.text}\n[cut: the first ${a.text.length.toLocaleString('en-US')} of ${a.cut.toLocaleString('en-US')} characters]` : a.text];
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
  // The engine's state lines at this place: named and counted in the text, nothing to open.
  if (a.kind === 'lines') return line(`Engine: ${plural(a.count ?? 1, 'state line')}`, a.text, null);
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
  return {
    ...a,
    text: [...tally].map(([name, n]) => (n > 1 ? `${name} \u00d7${n}` : name)).join(', '),
    count: (a.count ?? 1) + (b.count ?? 1),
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
