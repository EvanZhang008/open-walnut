/**
 * A task's own MEMORY.md (agent-memory.ts): its limits and the one sentence that says what it is.
 * A leaf module, imported by the system prompt (session-context.ts) and the ops without the rest. The
 * numbers and sentences are agent-memory-room.ts's, the one rule a host's offline copy decides by too.
 */
import { createAgentMemoryRoom } from './agent-memory-room.js';
import { NOTE_LEFT_OUT_FILE } from '../note-sections.js';

/** How much the file holds (agent-memory-room.ts): the rule and its words, shared with a host's offline copy. */
export const AGENT_MEMORY_ROOM = createAgentMemoryRoom();

/**
 * Past this the agent is asked, at every turn end, to rewrite it shorter: three quarters of the
 * limit, so a few turn-end entries (a few hundred characters each) still land while it tightens,
 * and the rewrite has room for the lines Walnut keeps (agent-memory-keep.ts).
 */
export const AGENT_MEMORY_SOFT_CHARS = AGENT_MEMORY_ROOM.SOFT;
/**
 * A write past this is refused whole (about 1,500 tokens). It is the length a compaction reads
 * back, so the file always comes back whole (2026-12-11: a lead with 17,575 characters had only
 * its first 6,000 read back and answered against its own subtask's design).
 */
export const AGENT_MEMORY_MAX_CHARS = AGENT_MEMORY_ROOM.MAX;

/**
 * What the file is, the one sentence every place that tells an agent says (prompt, ask, readback, ops).
 * Where each part stands is part of the overview: a lead's tracking of its tasks lives here, so a
 * compaction never loses it (session-context.ts LEAD_TRACKING_LINE); the steps that got there do not.
 */
export const AGENT_MEMORY_IS = AGENT_MEMORY_ROOM.IS;
/** Where what is not the overview goes. */
export const AGENT_MEMORY_ELSEWHERE = AGENT_MEMORY_ROOM.ELSEWHERE;

/**
 * The file in the task's memory folder (memory-folder.ts) that takes, word for word and in order,
 * the kept lines (another writer's, or the user's words: agent-memory-keep.ts) MEMORY.md has no room
 * for. Walnut only appends to it; a node never writes or removes it.
 */
export const FROM_THE_USER_FILE = AGENT_MEMORY_ROOM.FILE;

/**
 * The file in the task's memory folder that takes, word for word, in order and dated, every line a
 * rewrite of MEMORY.md left out (agent-memory.ts fitAgentMemory), so no line a writer had ever leaves
 * disk (2026-12-11: leads' rewrites to the new limit lost about 165 and 120 of their own rule lines).
 * Walnut only appends to it; a node reads it on demand and never writes or removes it; no prompt
 * reads it back whole, and it is not counted in MEMORY.md's size.
 */
export const LEFT_OUT_FILE = 'left-out.md';

// The names are plain words and dashes: no character in them needs escaping. NOTE_LEFT_OUT_FILE is the task
// note's own left-out file (note-sections.ts): the same kind of file, appended by the turn-end summary.
const APPENDED_RE = new RegExp(`^(${[FROM_THE_USER_FILE, LEFT_OUT_FILE, NOTE_LEFT_OUT_FILE].map((f) => f.slice(0, -'.md'.length)).join('|')})(?:\\.part-(\\d{4}-\\d{2}-\\d{2})(?:-(\\d+))?)?\\.md$`);

/**
 * One of the files Walnut appends lines to (MEMORY.md's FROM_THE_USER_FILE and LEFT_OUT_FILE, the task note's
 * NOTE_LEFT_OUT_FILE), or an earlier part of
 * one, renamed when it was full (artifacts/node-memory.ts appendLines): `left-out.part-2026-12-11.md`, `-2` for a
 * second the same day. `part` is that part's day and number; undefined for any other name. The `.part-` suffix is one
 * no agent picks for a note of its own: its `left-out-2026-12-11.md` stays its own (2026-12-11 review). Pure.
 */
export function appendedFileOf(name: string): { file: string; part?: { day: string; n: number } } | undefined {
  const m = APPENDED_RE.exec(name);
  if (!m) return undefined;
  return { file: `${m[1]}.md`, ...(m[2] ? { part: { day: m[2], n: Number(m[3] ?? 1) } } : {}) };
}
export const isAppendedFile = (name: string): boolean => !!appendedFileOf(name);
/** The name of an earlier part of one of Walnut's appended files (appendedFileOf reads it back). */
export const appendedPartName = (file: string, day: string, n: number): string => `${file.slice(0, -'.md'.length)}.part-${day}${n > 1 ? `-${n}` : ''}.md`;

/** The line MEMORY.md keeps once kept lines moved out (agent-memory.ts moveOverflow): neither a kept line itself nor ever moved. */
export const MOVED_POINTER = `- Walnut moved kept lines this file had no room for, word for word, to ${FROM_THE_USER_FILE} in your memory folder (agent_memory_read {"file":"${FROM_THE_USER_FILE}"}).`;
/** The line MEMORY.md keeps once a rewrite left lines out (agent-memory.ts fitAgentMemory): like MOVED_POINTER, never left out. */
export const LEFT_OUT_POINTER = `- Walnut keeps every line your rewrites left out, word for word, in ${LEFT_OUT_FILE} in your memory folder (agent_memory_read {"file":"${LEFT_OUT_FILE}"}).`;

/**
 * One of Walnut's own lines in MEMORY.md (the two pointers): no sentence of the writer's, never moved or left
 * out, and counted in no size the writer is judged by (not its own text, not the kept lines, not whether a
 * replace leaves the file shorter). 2026-12-11 review: counted, the left-out pointer refused a 5,921-character
 * file rewritten at the same size, refused a 7,023 one rewritten to 6,907, and moved kept lines out to fit itself.
 */
export const isWalnutMemoryLine = (line: string): boolean => {
  const t = line.trim();
  return t === MOVED_POINTER || t === LEFT_OUT_POINTER;
};

/** A MEMORY.md text without Walnut's own lines: what every size of it is measured on. */
export const withoutWalnutLines = (text: string): string => text.split('\n').filter((l) => !isWalnutMemoryLine(l)).join('\n');

/**
 * `text` holding each of Walnut's own lines at most once, and each of `want` it lacks added at its end. The one
 * place a writer puts the pointers back (agent-memory.ts fitAgentMemory, artifacts/node-memory.ts changeNodeMemory).
 * A repeat is taken out: the lines count in no size, so 60 copies of one passed the limit and a compaction read
 * them all back (2026-12-11 review). Pure; a text with nothing to change comes back as it was.
 */
export function withWalnutLines(text: string, want: Iterable<string> = []): string {
  const seen = new Set<string>();
  const lines = text.split('\n');
  const kept = lines.filter((l) => {
    if (!isWalnutMemoryLine(l)) return true;
    const t = l.trim();
    if (seen.has(t)) return false;
    seen.add(t);
    return true;
  });
  let out = kept.length === lines.length ? text : kept.join('\n');
  for (const p of want) {
    if (seen.has(p.trim())) continue;
    seen.add(p.trim());
    out = out.trim() ? `${out.trimEnd()}\n${p}` : p;
  }
  return out;
}
