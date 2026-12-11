/**
 * A task's own MEMORY.md (agent-memory.ts): its limits and the one sentence that says what it is.
 * A leaf module, imported by the system prompt (session-context.ts) and the ops without the rest.
 */

/**
 * Past this the agent is asked, at every turn end, to rewrite it shorter: three quarters of the
 * limit, so a few turn-end entries (a few hundred characters each) still land while it tightens,
 * and the rewrite has room for the lines Walnut keeps (agent-memory-keep.ts).
 */
export const AGENT_MEMORY_SOFT_CHARS = 4_500;
/**
 * A write past this is refused whole (about 1,500 tokens). It is the length a compaction reads
 * back, so the file always comes back whole (2026-12-11: a lead with 17,575 characters had only
 * its first 6,000 read back and answered against its own subtask's design).
 */
export const AGENT_MEMORY_MAX_CHARS = 6_000;

/**
 * What the file is, the one sentence every place that tells an agent says (prompt, ask, readback, ops).
 * Where each part stands is part of the overview: a lead's tracking of its tasks lives here, so a
 * compaction never loses it (session-context.ts LEAD_TRACKING_LINE); the steps that got there do not.
 */
export const AGENT_MEMORY_IS = 'the overview of your work now (its parts, who owns each and where it stands, key facts and numbers), not a log';
/** Where what is not the overview goes. */
export const AGENT_MEMORY_ELSEWHERE = 'the steps done go in your task note, a learning with its proof in ORG memory and a rule the user gave in ORG rules (org_rule_write)';

/**
 * The file in the task's memory folder (memory-folder.ts) that takes, word for word and in order,
 * the kept lines (another writer's, or the user's words: agent-memory-keep.ts) MEMORY.md has no room
 * for. Walnut only appends to it; a node never writes or removes it.
 */
export const FROM_THE_USER_FILE = 'from-the-user.md';

/** The one line a file over the limit gets wherever its size is shown (the ops; the web panel says the same words). */
export const MEMORY_OVER_LIMIT_LINE = 'Over the limit: new entries are refused until it is rewritten shorter.';
