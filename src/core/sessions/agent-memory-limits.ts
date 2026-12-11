/**
 * A task's own MEMORY.md (agent-memory.ts): its limits and the one sentence that says what it is.
 * A leaf module, imported by the system prompt (session-context.ts) and the ops without the rest. The
 * numbers and sentences are agent-memory-room.ts's, the one rule a host's offline copy decides by too.
 */
import { createAgentMemoryRoom } from './agent-memory-room.js';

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
