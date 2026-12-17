/**
 * The agent's own MEMORY.md: the overview of its work Main, every lead (VP) and every leader task
 * keep for themselves. 2026-10-27, the user, after Main put a deadline they did not need into its
 * Brief: "the brief is for people, only what is important goes in ... you can put it in your own
 * notes", "every agent can have its own notes; Walnut must control its length, but not too
 * tightly", "call it memory.md, every CEO, VP and leader has one".
 *
 * What it is (2026-12-11, the user, after a lead lost the big picture over 74 compactions with a
 * 17,575-character file: "the leader should have its own note, with a length limit", "simple,
 * effective, not too long, kept up to date, concise"): the overview of the agent's work now, its
 * parts, who owns each and where it stands, key facts and numbers (AGENT_MEMORY_IS). The steps done
 * go in the task note, a learning with its proof in ORG memory, a rule the user gave in ORG rules
 * (AGENT_MEMORY_ELSEWHERE).
 * Not shown to the user by default (no Brief, Board, status line, chat or task list); a view that
 * shows it reads its own route, folded and read-only.
 *
 * Not the global MEMORY.md / USER.md (memory_read / memory_write, the user's standing memory):
 * this one is a file in Walnut's artifacts folder (`artifacts/nodes/<taskId>/MEMORY.md`,
 * artifacts/node-memory.ts), is named with the task everywhere, and is read and written through
 * agent_memory_read / agent_memory_write.
 *
 * Length: the limit is what a compaction reads back, so the whole file always comes back. Past
 * AGENT_MEMORY_SOFT_CHARS every turn-end ask tells the agent to rewrite it shorter; a write past
 * AGENT_MEMORY_MAX_CHARS is refused whole and says what to do, never cut (fitAgentMemory). A file
 * an older Walnut let grow past the limit still reads; its readback says it must be rewritten, and
 * every rewrite that leaves it shorter lands, so it comes under step by step and never sticks
 * (2026-12-11 review: a lead's 19,464-character file held 6,185 of lines Walnut keeps, so no rewrite
 * could come under and every write was refused). Kept lines past half the limit move, word for word,
 * to FROM_THE_USER_FILE in the memory folder (moveOverflow). Walnut never cuts a word on disk.
 *
 * No line a writer had ever leaves disk (2026-12-11: leads' rewrites to the new limit lost about 165 and 120
 * of their own rule lines, listed only, capped, in the file's header): every line a replace leaves out,
 * confirm_drop's included, goes word for word to LEFT_OUT_FILE beside FROM_THE_USER_FILE (fitAgentMemory's
 * `leftOut`, appended by node-memory.ts under the same locks), and MEMORY.md keeps LEFT_OUT_POINTER.
 */
import type { Task } from '../types.js';
import { cutEnd } from '../text-cut.js';
import { orgDisplayTitle } from '../org/org-tree.js';
import { capped, codeLines, guardOf, keepGuarded, KEPT_HEADING, shownItem, writerName } from './agent-memory-keep.js';
import {
  AGENT_MEMORY_ELSEWHERE, AGENT_MEMORY_IS, AGENT_MEMORY_MAX_CHARS, AGENT_MEMORY_ROOM as ROOM, AGENT_MEMORY_SOFT_CHARS, FROM_THE_USER_FILE, LEFT_OUT_FILE,
  LEFT_OUT_POINTER, MOVED_POINTER, isWalnutMemoryLine as isPointer, withoutWalnutLines, withWalnutLines,
} from './agent-memory-limits.js';

/** Who made a write: the user, another task, or a caller Walnut cannot name. */
export type AgentMemoryWriter = 'human' | 'agent' | `task:${string}`;

export interface AgentMemory {
  text: string;
  at: string;
  /**
   * A turn-end answer that was not written because it was over the limit: the next ask says so. `chars`
   * is the size it would have had, `kept` what the lines Walnut keeps hold of it (the rest its own text).
   */
  refused?: { at: string; chars: number; kept?: number };
  /**
   * The latest write by someone other than the task's own session, and when (2026-10-27: a
   * worker's lines written into its lead's file read, after a compaction, as the lead's own
   * notes). `by_name` is the writer as the user reads it, none for the user. The owner appends
   * at every turn end, so its appends keep the record; only the owner replacing the whole file
   * (it has then rewritten every line itself) clears it.
   */
  by?: AgentMemoryWriter;
  by_name?: string;
  by_at?: string;
  /**
   * What the owner's last whole rewrite left out (agent-memory-keep.ts): said once in the next ask. `left`:
   * how many of the file's lines it left out, kept word for word in LEFT_OUT_FILE.
   */
  /** `trimmed`: the lines Walnut took off the end of a turn-end rewrite past its room (trimOwnTail), as shown. */
  dropped?: { at: string; items: string[]; kept: number; left?: number; trimmed?: string[] };
  /** Kept lines Walnut moved to FROM_THE_USER_FILE (moveOverflow): the last move and how many lines in all. */
  moved?: { at: string; lines: number };
}

export type AgentMemoryWriterStamp = { by: AgentMemoryWriter; by_name?: string };

/**
 * The writer record a write leaves. `stamp` is the writer when it is not the task's own session
 * (null for its own): another's write records itself with its time, the owner's append keeps the
 * record there, the owner's replace clears it.
 */
export function agentMemoryWriterAfter(
  current: AgentMemory | undefined, mode: 'replace' | 'append', stamp: AgentMemoryWriterStamp | null, nowIso: string,
): Pick<AgentMemory, 'by' | 'by_name' | 'by_at'> {
  if (stamp) return { by: stamp.by, ...(stamp.by_name ? { by_name: stamp.by_name } : {}), by_at: nowIso };
  if (mode === 'append' && current?.by) {
    return { by: current.by, ...(current.by_name ? { by_name: current.by_name } : {}), by_at: current.by_at ?? current.at };
  }
  return {};
}

const WRITER_NAME_MAX = 60;

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}\u2026` : s;
}

/** A writer task as the user reads it: "the CEO", "the Growth VP", `the task "..."`; at most 60 characters. */
export function agentMemoryWriterName(task: Pick<Task, 'title' | 'org_role' | 'org_name'> | undefined): string {
  if (!task) return 'an agent';
  const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
  if (task.org_role === 'main' || task.org_role === 'lead') return clip(`the ${flat(orgDisplayTitle(task))}`, WRITER_NAME_MAX);
  return `the task "${clip(flat(task.title), WRITER_NAME_MAX - 'the task ""'.length)}"`;
}

/** One line for whoever reads the file back when someone other than its own session wrote in it; '' otherwise. */
export function agentMemoryWriterNote(memory: Pick<AgentMemory, 'at' | 'by' | 'by_name' | 'by_at'> | null | undefined): string {
  if (!memory?.by) return '';
  return `Last written by ${writerName(memory.by, memory.by_name)} at ${memory.by_at ?? memory.at}.`;
}

export {
  AGENT_MEMORY_ELSEWHERE, AGENT_MEMORY_IS, AGENT_MEMORY_MAX_CHARS, AGENT_MEMORY_SOFT_CHARS, FROM_THE_USER_FILE, LEFT_OUT_FILE, LEFT_OUT_POINTER, MOVED_POINTER,
} from './agent-memory-limits.js';

/** Main, every lead, and every task leading open subtasks keeps one; a plain worker uses its task note. */
export function keepsAgentMemory(task: Pick<Task, 'org_role'>, hasOpenSubtasks: boolean): boolean {
  return task.org_role === 'main' || task.org_role === 'lead' || hasOpenSubtasks;
}

/**
 * The words a refusal says, the Mac's and a host's alike (agent-memory-room.ts, which a host's offline copy
 * runs too): the writer's own characters, what the kept lines hold and the room left. `before`: the file's
 * size now (an older Walnut's file can be over the limit).
 */
export function agentMemoryTooLongMessage(own: number, kept = 0, before = 0): string {
  return ROOM.tooLong(own, kept, before);
}

export class AgentMemoryTooLongError extends Error {
  readonly code = 'agent_memory_too_long';
  /** The size the write would have left, once kept lines past their room moved out. */
  readonly chars: number;
  /** What the lines Walnut keeps would hold of it (at most half the limit): what is left in the file, not every kept line. */
  readonly kept: number;
  /** The file's size when it was already over the limit (an older Walnut's), else 0. */
  readonly overBefore: number;
  /** `own`: the writer's own characters; `kept`: every kept line's (agent-memory-room.ts). */
  constructor(readonly own: number, keptAll = 0, before = 0) {
    super(agentMemoryTooLongMessage(own, keptAll, before));
    this.chars = ROOM.sizeAfter(own, keptAll);
    this.kept = ROOM.keptHeld(keptAll);
    this.overBefore = before > AGENT_MEMORY_MAX_CHARS ? before : 0;
  }
}

/** A dated entry as an append adds it; another writer's says whose it is ("(by the Walnut VP)"), so a rewrite never drops it silently. */
export function agentMemoryEntry(content: string, nowIso: string, tag?: string): string {
  return `- ${nowIso.slice(0, 10)}${tag ? ` ${tag}` : ''}: ${content.trim().replace(/^-\s*/, '')}`;
}

/** Kept lines always have this much room; past it they move out when the file is over the limit. */
const KEPT_ROOM = ROOM.KEPT_ROOM;

/**
 * For each line, whether Walnut keeps it (agent-memory-keep.ts guardOf). None is a heading (the Kept
 * heading names the user), a line of a code fence or a table row (keepGuarded weighs no code either):
 * moved out, it would break what it is part of, so it counts as the writer's own.
 */
function keptMask(lines: readonly string[]): boolean[] {
  const code = codeLines(lines);
  return lines.map((l, i) => !isPointer(l) && !code[i] && !/^\s*(?:#|\|)/.test(l) && !!guardOf(l));
}

/** Characters of the file that are not kept lines (nor a pointer): the writer's own share. Its last `pinned` lines count as its own. */
export function ownChars(text: string, pinned = 0): number {
  const lines = text.split('\n');
  const kept = keptMask(lines);
  let other = 0;
  lines.forEach((l, i) => { if (i < lines.length - pinned && (isPointer(l) || kept[i])) other += l.length + 1; });
  return Math.max(0, text.length - other);
}

/**
 * A text's sizes as the room rule reads them (agent-memory-room.ts): the writer's own and the kept lines', and
 * `chars` their sum. Walnut's own lines (the pointers, agent-memory-limits.ts isWalnutMemoryLine) count in none:
 * every check and every screen that compares the file with the limit reads these.
 */
export function agentMemorySizes(text: string, pinned = 0): { chars: number; own: number; kept: number } {
  const bare = withoutWalnutLines(text);
  const own = ownChars(bare, pinned);
  return { chars: bare.length, own, kept: bare.length - own };
}

/**
 * A file over the limit whose kept lines take more than half of it: the kept lines past their room
 * move out, word for word and in order (the first ones stay: the writer's own text holds those it
 * kept in place, the Kept heading those it left out), and MOVED_POINTER names where. Their room is
 * half the limit, or all the writer's own text leaves, so own text within its half always fits.
 * The last `pinned` lines (an entry being added) never move and count as the writer's own: an entry
 * that does not fit is refused, never moved out as it lands. Pure: the caller writes `moved` to
 * FROM_THE_USER_FILE before the file (node-memory.ts).
 */
export function moveOverflow(text: string, pinned = 0): { text: string; moved: string[] } {
  const lines = text.split('\n');
  const mask = keptMask(lines);
  const kept = lines.map((_, i) => (i < lines.length - pinned && mask[i] ? i : -1)).filter((i) => i >= 0);
  // The sizes as the room rule counts them (agent-memory-room.ts), Walnut's own lines in none: a file it says fits comes under.
  const { chars, own, kept: keptChars } = agentMemorySizes(text, pinned);
  if (chars <= AGENT_MEMORY_MAX_CHARS || keptChars <= KEPT_ROOM) return { text, moved: [] };
  // The pointer this move adds takes no room: no kept line moves out to fit it.
  const room = Math.max(KEPT_ROOM, AGENT_MEMORY_MAX_CHARS - own);
  const out = new Set<number>();
  let used = 0;
  for (const i of kept) {
    // Once one does not fit, it and every one after it move: the order holds in both files.
    if (!out.size && used + lines[i]!.length + 1 <= room) used += lines[i]!.length + 1;
    else out.add(i);
  }
  if (!out.size) return { text, moved: [] };
  const left = lines.filter((_, i) => !out.has(i));
  // The pointer goes after the kept lines that stayed, before a pinned entry.
  if (!left.includes(MOVED_POINTER)) left.splice(left.length - pinned, 0, MOVED_POINTER);
  return { text: left.join('\n').trim(), moved: [...out].map((i) => lines[i]!) };
}

/**
 * What a write leaves: the text, what a rewrite kept and left out (agent-memory-keep.ts, the sentences said
 * back), the kept lines moved out, and `leftOut`: every line of the file it held that is in neither the new
 * text nor `moved`, whole and in order, for LEFT_OUT_FILE.
 */
export interface AgentMemoryFit { text: string; kept: string[]; dropped: string[]; moved: string[]; leftOut: string[]; trimmed?: string[] }

const lineSet = (text: string): Set<string> => new Set(text.split('\n').map((l) => l.trim()).filter(Boolean));

/**
 * The one rule every writer of the file follows (the route, the turn-end answer, a replay of a write
 * made while away). `append` adds a dated entry; `replace` sets the whole text, and the kept lines it
 * left out go back (keepGuarded, unless `confirmDrop`). It lands when the writer's own text fits its
 * room (agent-memory-room.ts fits, the rule a host's offline copy decides by too), kept lines past
 * their room moving out (moveOverflow); a replace also lands when it leaves the file shorter than it
 * was (an older Walnut's long file comes under step by step). With `trim` (the turn-end answer, which has no
 * second try) a replace past its room lands with its last own lines moved out (trimOwnTail). Anything else is
 * refused whole.
 */
export function fitAgentMemory(
  current: string, content: string, mode: 'replace' | 'append', nowIso: string, opts: { tag?: string; confirmDrop?: boolean; trim?: boolean } = {},
): AgentMemoryFit {
  const before = current.trim();
  const entry = mode === 'append' ? agentMemoryEntry(content, nowIso, opts.tag) : '';
  // Walnut's own lines are measured in no size, so each is held once before anything is measured (withWalnutLines).
  const base = withWalnutLines(before);
  let text = mode === 'append' ? withWalnutLines([base, entry].filter(Boolean).join('\n')) : withWalnutLines(content.trim());
  let kept: string[] = [];
  let dropped: string[] = [];
  let leftOut: string[] = [];
  let trimmed: string[] = [];
  if (mode === 'replace' && before) {
    // Walnut's own lines are no sentence of the writer's: never weighed as left out (they come back below).
    const k = keepGuarded(before.split('\n').filter((l) => !isPointer(l.trim())).join('\n'), text, opts.confirmDrop === true);
    const had = lineSet(before);
    // The pointer to the moved lines stays while they are there.
    text = withWalnutLines(k.text, had.has(MOVED_POINTER) ? [MOVED_POINTER] : []);
    kept = k.kept; dropped = k.dropped;
    // Every line the new text does not hold word for word goes to LEFT_OUT_FILE, whole and in order (a line kept
    // in other words, confirm_drop's guarded lines, a heading, code): none leaves disk. Moved lines come out of the
    // new text, so what it holds now is what stays or moves.
    const now = lineSet(text);
    leftOut = before.split('\n').filter((l) => l.trim() && !now.has(l.trim()) && !isPointer(l));
    text = withWalnutLines(text, leftOut.length || had.has(LEFT_OUT_POINTER) ? [LEFT_OUT_POINTER] : []);
  }
  // A replace that leaves the file shorter lands as it is (below): only one that does not is trimmed.
  if (mode === 'replace' && opts.trim && agentMemorySizes(moveOverflow(text).text).chars >= agentMemorySizes(before).chars) {
    // A turn-end rewrite past its room lands with its last own lines moved out (trimOwnTail), each kept word for word
    // in LEFT_OUT_FILE and named in the next ask, instead of the whole answer being refused.
    const t = trimOwnTail(text);
    if (t.trimmed.length) {
      text = withWalnutLines(t.text, [LEFT_OUT_POINTER]);
      // The file's lines the text no longer holds, then the answer's own new lines it took.
      const now = lineSet(text);
      const had = lineSet(before);
      // A new line once (an answer can repeat one), and none the text still holds elsewhere.
      const added = t.trimmed.filter((l, i, all) => !had.has(l.trim()) && !now.has(l.trim()) && all.indexOf(l) === i);
      leftOut = [...before.split('\n').filter((l) => l.trim() && !now.has(l.trim()) && !isPointer(l)), ...added];
      trimmed = t.trimmed;
    }
  }
  // An entry's lines are its own; a repeat of a Walnut line it carried is gone, so they are counted from the text.
  const pinned = mode === 'append' ? text.split('\n').length - (base ? base.split('\n').length : 0) : 0;
  const size = agentMemorySizes(text, pinned);
  const m = moveOverflow(text, pinned);
  // Sizes without Walnut's own lines (agentMemorySizes): a pointer this write adds never makes it longer or refused.
  const after = agentMemorySizes(m.text).chars;
  const was = agentMemorySizes(before).chars;
  const shorter = mode === 'replace' && after < was;
  // The length check stays beside the rule: a write never leaves a file over the limit unless it is shorter.
  if (!shorter && (!ROOM.fits(size.own, size.kept) || after > AGENT_MEMORY_MAX_CHARS)) {
    throw new AgentMemoryTooLongError(size.own, size.kept, was);
  }
  return { text: m.text, kept, dropped, moved: m.moved, leftOut, ...(trimmed.length ? { trimmed } : {}) };
}

/** The most trimOwnTail takes (2026-12-17: one lead's rewrites were 6,297 to 6,452 characters against a room of 5,626 with 374 kept). */
export const TRIM_MAX_CHARS = 1_500;

/**
 * `text` with its writer's own lines taken from its end, one by one, until its own text fits its room
 * (agent-memory-room.ts fits): never a kept line, a heading, a code line or one of Walnut's own lines.
 * 2026-12-17 audit: 18 turn-end rewrites in a day came out a few hundred characters past their room (a
 * model does not count characters), and each refusal kept the file as it was, every change of that
 * turn lost to it. At most TRIM_MAX_CHARS go. `trimmed`: the lines taken, in their order. Pure.
 */
export function trimOwnTail(text: string): { text: string; trimmed: string[] } {
  const lines = text.split('\n');
  const kept = keptMask(lines);
  const code = codeLines(lines);
  const out = new Set<number>();
  // Only own lines go, so the kept lines' share and the room stay; each line taken is its length and its break.
  const { own, kept: keptChars } = agentMemorySizes(text);
  const over = own - ROOM.ownRoom(keptChars);
  let taken = 0;
  for (let i = lines.length - 1; i >= 0 && taken < over && taken <= TRIM_MAX_CHARS; i--) {
    const l = lines[i]!;
    // Never a kept line, a heading, a table row, code or one of Walnut's own lines.
    if (!l.trim() || kept[i] || code[i] || isPointer(l) || /^\s*(?:#|\|)/.test(l)) continue;
    out.add(i);
    taken += l.length + 1;
  }
  // Only a few lines past the room: an answer far past it (or one long line) is refused whole, as before.
  if (!out.size || taken > TRIM_MAX_CHARS || taken < over) return { text, trimmed: [] };
  const left = lines.filter((_, i) => !out.has(i)).join('\n').trim();
  const z = agentMemorySizes(left);
  if (!ROOM.fits(z.own, z.kept)) return { text, trimmed: [] };
  return { text: left, trimmed: lines.filter((_, i) => out.has(i)) };
}

/**
 * Whether a left-out record still has something to say: sentences, kept lines or lines kept in LEFT_OUT_FILE.
 * The one test of it (droppedRecord, droppedNote, a write that carries the record on): a record holding only
 * `left` was wiped by the next write before its note reached the agent (2026-12-11 review).
 */
export function hasDroppedRecord(d: AgentMemory['dropped'] | undefined): d is NonNullable<AgentMemory['dropped']> {
  return !!d && (d.items.length > 0 || d.kept > 0 || (d.left ?? 0) > 0 || (d.trimmed?.length ?? 0) > 0);
}

/** The left-out record a replace leaves for the next ask (AgentMemory.dropped), or undefined when it left nothing out. */
export function droppedRecord(f: AgentMemoryFit, nowIso: string): AgentMemory['dropped'] {
  const trimmed = f.trimmed?.length ? { trimmed: capped(f.trimmed.map((l) => shownItem(l.trim().replace(/^[-*]\s+/, '')))) } : {};
  const d = { at: nowIso, items: f.dropped, kept: f.kept.length, ...(f.leftOut.length ? { left: f.leftOut.length } : {}), ...trimmed };
  return hasDroppedRecord(d) ? d : undefined;
}

// The field's label at a line start, bold or not ("AGENT_MEMORY:", "**AGENT_MEMORY:**", "**AGENT_MEMORY**:"),
// or alone on its line with no colon.
const LABEL_RE = /^[ \t]*(?:#+[ \t]*)?(?:\*\*)?AGENT_MEMORY(?:\*\*)?[ \t]*(?::(?:\*\*)?[ \t]*|(?=\r?\n|$))/gim;

/**
 * The report split at its LAST AGENT_MEMORY label: the field is everything after it, and the head
 * is what every other field is read from. The file is free text, so a line in it that looks like
 * another label ("STATUS: review pending", a bare "GOAL") must neither end it nor feed that field.
 */
export function splitAgentMemory(report: string): { head: string; field: string | null } {
  let last: RegExpExecArray | null = null;
  for (const m of report.matchAll(LABEL_RE)) last = m as RegExpExecArray;
  if (!last) return { head: report, field: null };
  return { head: report.slice(0, last.index).trimEnd(), field: report.slice(last.index + last[0].length).trim() };
}

export type AgentMemoryAsk = { mode: 'replace' | 'append'; content: string };

/**
 * What the field asks for: an entry to add (`append:`), the whole file (`replace:`), or nothing.
 * Only those two explicit forms write: "unchanged" in bold, in quotes or with a remark, or
 * anything unclear, keeps the file as it is (a stray answer must never overwrite it).
 */
export function readAgentMemoryField(field: string | null): AgentMemoryAsk | null {
  const t = (field ?? '').replace(/^<(?:one new entry|the whole file, rewritten)>\s*/i, '').trim();
  const m = t.match(/^[*_`"']*(append|replace)[*_`"']*[ \t]*:[*_`]*[ \t]*([\s\S]*)$/i);
  if (!m) return null;
  const content = m[2]!.replace(/^<(?:one new entry|the whole file, rewritten)>\s*/i, '').trim();
  if (!content) return null;
  return { mode: m[1]!.toLowerCase() as 'replace' | 'append', content };
}

/**
 * The memory a turn-end answer leaves, given the row as it is now and the `at` of the file the
 * ask showed. A rewrite of a file that changed since the ask (agent_memory_write meanwhile, or
 * another session) would erase that change, so it is skipped; an entry still goes on top.
 * Past the limit nothing is written and the refusal is kept for the next ask. null = no write.
 */
export function applyAgentMemoryAnswer(
  current: AgentMemory | undefined, ask: AgentMemoryAsk, shownAt: string | undefined, nowIso: string,
): { memory: AgentMemory & { move_out?: string[]; left_out?: string[] }; outcome: 'written' | 'refused' } | { memory: null; outcome: 'stale' } {
  if (ask.mode === 'replace' && (current?.at ?? undefined) !== shownAt) return { memory: null, outcome: 'stale' };
  try {
    // The owner's own answer: an entry keeps the record of another's write, a whole rewrite clears it.
    // A whole rewrite keeps the lines another session or the user wrote, and his words; what else left is said once.
    const f = fitAgentMemory(current?.text ?? '', ask.content, ask.mode, nowIso, { trim: true });
    const dropped = ask.mode === 'replace' ? droppedRecord(f, nowIso) : undefined;
    return {
      memory: {
        text: f.text, at: nowIso, ...agentMemoryWriterAfter(current, ask.mode, null, nowIso), ...(dropped ? { dropped } : {}),
        ...(f.moved.length ? { move_out: f.moved } : {}), ...(f.leftOut.length ? { left_out: f.leftOut } : {}),
      },
      outcome: 'written',
    };
  } catch (err) {
    if (!(err instanceof AgentMemoryTooLongError)) throw err;
    // None of the answer is written, so the last writer stays whoever it was. Its lines the file does not hold go to
    // LEFT_OUT_FILE all the same (node-memory.ts appends them, dated by the refusal, before the file), and the file
    // gains only the line naming it: a refused answer loses no line either (2026-12-14: one lead's 9 refused
    // rewrites in a day each held that turn's news, on no disk but a stream). An empty file stays empty.
    const text = current?.text ?? '';
    const had = lineSet(text);
    const unheld = ask.content.split('\n').filter((l) => l.trim() && !had.has(l.trim()) && !isPointer(l));
    return {
      memory: {
        ...current, text: unheld.length && text.trim() ? withWalnutLines(text, [LEFT_OUT_POINTER]) : text, at: current?.at ?? nowIso,
        refused: { at: nowIso, chars: err.chars, ...(err.kept ? { kept: err.kept } : {}) }, ...(unheld.length ? { left_out: unheld } : {}),
      },
      outcome: 'refused',
    };
  }
}

/**
 * The room the writer's own text has, said before it writes wherever a file under the limit shows its size (the
 * turn-end ask, agent_memory_read); '' when no kept lines take any of it, and past the limit (overNote says it then).
 * 2026-12-13: the Walnut VP's kept lines held 2,734 of its 6,000, its ask showed only chars="5409" limit="6000", and
 * 6 of its rewrites (5,597 to 6,163 characters) were refused for an own text past the 3,266 it never saw.
 */
export function agentMemoryRoomWords(own: number, kept: number): string {
  // The file as it is (own + kept), not as it would be once kept lines moved: past the limit overNote says the sizes.
  return kept > 0 && own + kept <= AGENT_MEMORY_MAX_CHARS ? `Its room: ${ROOM.sizeWords(own, kept)}.` : '';
}

/** The turn-end ask's MEMORY.md section: the file as it stands, and the rule for what goes in. Always the LAST field. */
/**
 * How the ask tells a node to write the user's words, the shape agent-memory-keep.ts guardOf knows for his words
 * (2026-12-17 audit: a VP's undated quotes read as its own lines and a rewrite let 13 of them go).
 */
export const HIS_WORDS_FORM = 'Write the user\'s words as `- <topic> (MM-DD): "<his words>"`, so every rewrite keeps them.';

export function agentMemoryPrompt(memory: AgentMemory | undefined, taskTitle: string): string {
  const text = memory?.text.trim() ?? '';
  // Measured as the limit is (agentMemorySizes: Walnut's own lines count in no size).
  const { chars: size, own, kept } = agentMemorySizes(text);
  const writer = agentMemoryWriterNote(memory);
  // Said before it writes, not only in a refusal: the room its own text has once kept lines take some.
  // A refusal says the same room in its own line.
  const roomWords = memory?.refused ? '' : agentMemoryRoomWords(own, kept);
  const room = roomWords ? `\n${roomWords}` : '';
  // The sizes the refusal had: its own text, what the kept lines held, the room (agent-memory-room.ts).
  const refused = memory?.refused
    ? `\nYour last answer (${memory.refused.chars} characters) was NOT written: ${ROOM.sizeWords(memory.refused.chars - (memory.refused.kept ?? 0), memory.refused.kept ?? 0)}.`
      + (size > AGENT_MEMORY_MAX_CHARS ? ' A replace that leaves the file shorter than now always lands.' : '')
      + ` Its lines the file does not hold are kept word for word in ${LEFT_OUT_FILE}, as every line a rewrite leaves out is.`
    : '';
  // Said the turn after a write moved kept lines out (the file names where in its own line from then on), with where a rule among them goes.
  const moved = memory?.moved && memory.moved.at === memory.at ? `\n${movedNote(memory.moved)} A standing rule among them belongs in ORG rules (org_rule_write).` : '';
  const left = droppedNote(memory?.dropped);
  // Said only to a file that holds such lines: the ask is read at every turn end.
  const guards = text.split('\n').some((l) => guardOf(l))
    ? ` A rewrite keeps lines marked "(by ...)" and lines with the user's words: one left out is kept under "${KEPT_HEADING}" (agent_memory_write confirm_drop drops one no longer valid).`
    : '';
  const form = ` ${HIS_WORDS_FORM}`;
  return `
Last, YOUR OWN MEMORY.md (of "${taskTitle.replace(/"/g, "'")}", for you only; not Walnut's global MEMORY.md): ${AGENT_MEMORY_IS}; ${AGENT_MEMORY_ELSEWHERE}.
${text ? `<own_memory chars="${size}" limit="${AGENT_MEMORY_MAX_CHARS}">\n${text}\n</own_memory>${writer ? `\n${writer}` : ''}` : 'It is empty.'}${overNote(text)}${room}
A file past ${AGENT_MEMORY_MAX_CHARS} characters is not written at all.${form}${guards}${refused}${left}${moved}
Answer with exactly one of: "AGENT_MEMORY: unchanged", "AGENT_MEMORY: append: <one new entry>", or "AGENT_MEMORY: replace:" followed by the whole file on the next lines. Write nothing after it.
AGENT_MEMORY:`;
}

/**
 * What the ask says of a file past its soft point or past the limit (one an older Walnut let grow): '' under both.
 * A file over the limit only by the lines Walnut keeps (its own text fits its room) is not asked to shrink:
 * no answer of the agent's could bring it under, and asking every turn end was the loop (2026-12-11 review).
 * Both name the sizes (agent-memory-room.ts sizeWords), as every screen that says the file is over does.
 */
function overNote(text: string): string {
  const { chars: size, own, kept } = agentMemorySizes(text);
  if (size > AGENT_MEMORY_MAX_CHARS && ROOM.fits(own, kept)) {
    return `\nIt is over the ${AGENT_MEMORY_MAX_CHARS}-character limit only by the lines Walnut keeps: ${ROOM.sizeWords(own, kept)}. You are not asked to shorten it; your next entry moves those it has no room for, word for word, to ${FROM_THE_USER_FILE}.`;
  }
  if (size > AGENT_MEMORY_MAX_CHARS) {
    return `\nIt is over the ${AGENT_MEMORY_MAX_CHARS}-character limit (an older Walnut allowed more), so no entry can be added: ${ROOM.sizeWords(own, kept)}. Answer with replace and the whole file rewritten as the overview; a replace shorter than now always lands, so a step toward it counts.`;
  }
  return size > AGENT_MEMORY_SOFT_CHARS
    ? `\nIt is over ${AGENT_MEMORY_SOFT_CHARS} characters: answer with replace and the whole file rewritten shorter, to about ${AGENT_MEMORY_SOFT_CHARS}, keeping what is still true (merge entries, drop what is done, move progress out).`
    : '';
}

/** What the last rewrite left out, said once: '' when nothing. */
export function droppedNote(d: AgentMemory['dropped']): string {
  if (!hasDroppedRecord(d)) return '';
  // Lines Walnut took for room, said apart: the file is at its room, so an entry putting one back would be refused.
  const trimmed = d.trimmed?.length
    ? `\nYour last rewrite (${d.at}) was past its room, so Walnut wrote it with these last lines of your own text taken out (kept word for word in ${LEFT_OUT_FILE}). To keep one, make room in your next rewrite (replace: merge lines, drop what is done) and put it back there; an append of it would not fit:\n${d.trimmed.map((x) => `- ${x}`).join('\n')}`
    : '';
  const items = d.items.length
    ? `\nYour last rewrite (${d.at}) left out these sentences. Any still valid (a rule someone gave you, a correction, his words) goes back now, with append:\n${d.items.map((x) => `- ${x}`).join('\n')}`
    : '';
  const kept = d.kept
    ? `\nIt also dropped ${d.kept} line${d.kept === 1 ? '' : 's'} another session or the user wrote, or holding his own words: they were kept, under "${KEPT_HEADING}". A rule the user gave belongs in ORG rules (org_rule_write); one no longer valid goes only through agent_memory_write mode replace with confirm_drop.`
    : '';
  // Said once: the file's pointer line names it from then on.
  const left = d.left
    ? `\nThe ${d.left} line${d.left === 1 ? '' : 's'} it left out ${d.left === 1 ? 'is' : 'are'} kept word for word in ${LEFT_OUT_FILE} (agent_memory_read {"file":"${LEFT_OUT_FILE}"}); `
      + 'a standing rule among them belongs in ORG rules (org_rule_write) or a note of your own (agent_memory_write file).'
    : '';
  return `${trimmed}${items}${kept}${left}`;
}

/** Where a write moved kept lines, as the readback and the next ask say it. */
const movedNote = (m: NonNullable<AgentMemory['moved']>): string =>
  `Walnut moved ${m.lines} kept line${m.lines === 1 ? '' : 's'} this file had no room for (last at ${m.at}), word for word, to ${FROM_THE_USER_FILE} in your memory folder: agent_memory_read {"file":"${FROM_THE_USER_FILE}"} reads them.`;

/**
 * A copy of the file that fits the limit: the whole file, or for one an older Walnut let grow past
 * it, its head up to the last line end inside the limit (no entry half; a file of one long line is
 * cut at the limit) and `{ more }` the characters left out. The compaction readback and a routine
 * run's copy (routines/offline-run.ts) both send this. Pure.
 */
export function agentMemoryHead(raw: string): { head: string; more: number } {
  // Walnut's own lines take no room of the limit (agentMemorySizes): a file at the limit with its pointers comes back whole.
  // Each counts once, and repeats are dropped before the cut: a file edited by hand to repeat one neither gets more room
  // nor pushes the newest entries out of the copy (2026-12-11 reviews).
  const text = withWalnutLines(raw);
  const own = new Set(text.split('\n').filter(isPointer).map((l) => l.trim()));
  const max = AGENT_MEMORY_MAX_CHARS + [...own].reduce((n, l) => n + l.length + 1, 0);
  if (text.length <= max) return { head: text, more: 0 };
  const room = cutEnd(text, max);
  const nl = text.lastIndexOf('\n', room);
  const cut = nl > room / 2 ? nl : room;
  return { head: text.slice(0, cut), more: text.length - cut };
}

/**
 * The line the compaction readback adds to a file over the limit, picked by the writer's own size as the
 * ask's overNote picks it: a file over only by the lines Walnut keeps still takes entries, so it is never
 * told that every entry is refused.
 */
export function overLimitLine(text: string): string {
  const { chars, own, kept } = agentMemorySizes(text);
  if (ROOM.fits(own, kept)) {
    return `It is ${chars} characters, over its ${AGENT_MEMORY_MAX_CHARS}-character limit only by the lines Walnut keeps: ${ROOM.sizeWords(own, kept)}. `
      + `Your next entry moves those it has no room for, word for word, to ${FROM_THE_USER_FILE}.`;
  }
  return `It is ${chars} characters, over its ${AGENT_MEMORY_MAX_CHARS}-character limit: ${ROOM.sizeWords(own, kept)}. Rewrite it now with agent_memory_write mode replace `
    + `(${AGENT_MEMORY_ELSEWHERE}); until then every entry added to it is refused.`;
}

/** The one line people and the ops read where a file over the limit shows its size (agent-memory-room.ts overShort). */
export function overLimitShort(text: string): string {
  const { own, kept } = agentMemorySizes(text);
  return ROOM.overShort(own, kept);
}

/**
 * After a compaction: the file read back whole, so the summary cannot lose it. A file an older
 * Walnut let grow past the limit comes back as its head (agentMemoryHead) with a line saying it
 * must be rewritten; the file itself is left as it is. '' when empty.
 */
export function agentMemoryAfterCompaction(task: Pick<Task, 'title'>, memory: AgentMemory | undefined): string {
  const text = memory?.text.trim();
  if (!text) return '';
  const { head, more } = agentMemoryHead(text);
  const shown = more
    ? `${head}\n… (${more} more characters; agent_memory_read reads the whole file)\n${overLimitLine(text)}`
    : text;
  const writer = agentMemoryWriterNote(memory);
  const moved = memory?.moved ? `\n${movedNote(memory.moved)}` : '';
  return `Your own MEMORY.md (for "${task.title}", yours only, not Walnut's global MEMORY.md): ${AGENT_MEMORY_IS}; agent_memory_write changes it.\n${writer ? `${writer}\n` : ''}${shown}${moved}`;
}
