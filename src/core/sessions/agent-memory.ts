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
 * parts, who owns each, key facts and numbers (AGENT_MEMORY_IS). Progress goes in the task note,
 * a learning with its proof in ORG memory, a rule the user gave in ORG rules (AGENT_MEMORY_ELSEWHERE).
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
 * AGENT_MEMORY_MAX_CHARS is refused whole and says what to do, never cut. A file an older Walnut
 * let grow past the limit still reads; its readback says it must be rewritten, and only a write
 * that brings it under lands. Walnut never cuts the file on disk.
 */
import type { Task } from '../types.js';
import { cutEnd } from '../text-cut.js';
import { orgDisplayTitle } from '../org/org-tree.js';
import { guardOf, keepGuarded, KEPT_HEADING, writerName } from './agent-memory-keep.js';
import { AGENT_MEMORY_ELSEWHERE, AGENT_MEMORY_IS, AGENT_MEMORY_MAX_CHARS, AGENT_MEMORY_SOFT_CHARS } from './agent-memory-limits.js';

/** Who made a write: the user, another task, or a caller Walnut cannot name. */
export type AgentMemoryWriter = 'human' | 'agent' | `task:${string}`;

export interface AgentMemory {
  text: string;
  at: string;
  /** A turn-end answer that was not written because it was over the limit: the next ask says so. */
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
  /** What the owner's last whole rewrite left out (agent-memory-keep.ts): said once in the next ask. */
  dropped?: { at: string; items: string[]; kept: number };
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

export { AGENT_MEMORY_ELSEWHERE, AGENT_MEMORY_IS, AGENT_MEMORY_MAX_CHARS, AGENT_MEMORY_SOFT_CHARS } from './agent-memory-limits.js';

/** Main, every lead, and every task leading open subtasks keeps one; a plain worker uses its task note. */
export function keepsAgentMemory(task: Pick<Task, 'org_role'>, hasOpenSubtasks: boolean): boolean {
  return task.org_role === 'main' || task.org_role === 'lead' || hasOpenSubtasks;
}

export class AgentMemoryTooLongError extends Error {
  readonly code = 'agent_memory_too_long';
  /** `kept`: characters of guarded lines the rewrite left out and Walnut put back (agent-memory-keep.ts). */
  constructor(readonly chars: number, readonly kept = 0) {
    super(`This MEMORY.md would be ${chars} characters, over the ${AGENT_MEMORY_MAX_CHARS} limit.${kept ? ` ${kept} of them are lines another session or the user wrote, or holding his words, that the rewrite left out and Walnut keeps: keep them in your text, shorter elsewhere, or drop one no longer valid with confirm_drop.` : ''} Nothing was written: rewrite the whole file with mode replace as ${AGENT_MEMORY_IS}, under ${AGENT_MEMORY_MAX_CHARS} characters; ${AGENT_MEMORY_ELSEWHERE}.`);
  }
}

/** The text a write leaves: `replace` sets it, `append` adds a dated entry. Throws past the limit. */
export function nextAgentMemory(current: string, content: string, mode: 'replace' | 'append', nowIso: string, tag?: string): string {
  const body = content.trim();
  // Another writer's entry says whose it is ("(by the Walnut VP)"): a rewrite never drops it silently (agent-memory-keep.ts).
  const text = mode === 'append'
    ? [current.trimEnd(), `- ${nowIso.slice(0, 10)}${tag ? ` ${tag}` : ''}: ${body.replace(/^-\s*/, '')}`].filter(Boolean).join('\n')
    : body;
  if (text.length > AGENT_MEMORY_MAX_CHARS) throw new AgentMemoryTooLongError(text.length);
  return text;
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
): { memory: AgentMemory; outcome: 'written' | 'refused' } | { memory: null; outcome: 'stale' } {
  if (ask.mode === 'replace' && (current?.at ?? undefined) !== shownAt) return { memory: null, outcome: 'stale' };
  try {
    // The owner's own answer: an entry keeps the record of another's write, a whole rewrite clears it.
    let text = nextAgentMemory(current?.text ?? '', ask.content, ask.mode, nowIso);
    // A whole rewrite keeps the lines another session or the user wrote, and his words; what else left is said once.
    let dropped: AgentMemory['dropped'];
    if (ask.mode === 'replace' && current?.text) {
      const k = keepGuarded(current.text, text);
      if (k.text.length > AGENT_MEMORY_MAX_CHARS) throw new AgentMemoryTooLongError(k.text.length, k.text.length - text.length);
      text = k.text;
      if (k.kept.length || k.dropped.length) dropped = { at: nowIso, items: k.dropped, kept: k.kept.length };
    }
    return { memory: { text, at: nowIso, ...agentMemoryWriterAfter(current, ask.mode, null, nowIso), ...(dropped ? { dropped } : {}) }, outcome: 'written' };
  } catch (err) {
    if (!(err instanceof AgentMemoryTooLongError)) throw err;
    // Nothing was written, so the last writer stays whoever it was.
    return { memory: { ...current, text: current?.text ?? '', at: current?.at ?? nowIso, refused: { at: nowIso, chars: err.chars, ...(err.kept ? { kept: err.kept } : {}) } }, outcome: 'refused' };
  }
}

/** The turn-end ask's MEMORY.md section: the file as it stands, and the rule for what goes in. Always the LAST field. */
export function agentMemoryPrompt(memory: AgentMemory | undefined, taskTitle: string): string {
  const text = memory?.text.trim() ?? '';
  const size = text.length;
  const writer = agentMemoryWriterNote(memory);
  const refused = memory?.refused
    ? `\nYour last answer (${memory.refused.chars} characters${memory.refused.kept ? `, ${memory.refused.kept} of them lines another session or the user wrote, or holding his words, that it left out and Walnut keeps` : ''}) was NOT written: it is over the ${AGENT_MEMORY_MAX_CHARS}-character limit. Give it again, shorter.`
    : '';
  const left = droppedNote(memory?.dropped);
  // Said only to a file that holds such lines: the ask is read at every turn end.
  const guards = text.split('\n').some((l) => guardOf(l))
    ? ` A rewrite keeps lines marked "(by ...)" and lines with the user's words: one left out is kept under "${KEPT_HEADING}" (agent_memory_write confirm_drop drops one no longer valid).`
    : '';
  return `
Last, YOUR OWN MEMORY.md (of "${taskTitle.replace(/"/g, "'")}", for you only; not Walnut's global MEMORY.md): ${AGENT_MEMORY_IS}; ${AGENT_MEMORY_ELSEWHERE}.
${text ? `<own_memory chars="${size}" limit="${AGENT_MEMORY_MAX_CHARS}">\n${text}\n</own_memory>${writer ? `\n${writer}` : ''}` : 'It is empty.'}${overNote(size)}
A file past ${AGENT_MEMORY_MAX_CHARS} characters is not written at all.${guards}${refused}${left}
Answer with exactly one of: "AGENT_MEMORY: unchanged", "AGENT_MEMORY: append: <one new entry>", or "AGENT_MEMORY: replace:" followed by the whole file on the next lines. Write nothing after it.
AGENT_MEMORY:`;
}

/** What the ask says of a file past its soft point or past the limit (one an older Walnut let grow): '' under both. */
function overNote(size: number): string {
  if (size > AGENT_MEMORY_MAX_CHARS) {
    return `\nIt is over the ${AGENT_MEMORY_MAX_CHARS}-character limit (an older Walnut allowed more), so no entry can be added: answer with replace and the whole file rewritten as the overview, under ${AGENT_MEMORY_MAX_CHARS}.`;
  }
  return size > AGENT_MEMORY_SOFT_CHARS
    ? `\nIt is over ${AGENT_MEMORY_SOFT_CHARS} characters: answer with replace and the whole file rewritten shorter, keeping what is still true (merge entries, drop what is done, move progress out).`
    : '';
}

/** What the last rewrite left out, said once: '' when nothing. */
export function droppedNote(d: AgentMemory['dropped']): string {
  if (!d || (!d.items.length && !d.kept)) return '';
  const items = d.items.length
    ? `\nYour last rewrite (${d.at}) left out these sentences. Any still valid (a rule someone gave you, a correction, his words) goes back now, with append:\n${d.items.map((x) => `- ${x}`).join('\n')}`
    : '';
  const kept = d.kept
    ? `\nIt also dropped ${d.kept} line${d.kept === 1 ? '' : 's'} another session or the user wrote, or holding his own words: they were kept, under "${KEPT_HEADING}". A rule the user gave belongs in ORG rules (org_rule_write); one no longer valid goes only through agent_memory_write mode replace with confirm_drop.`
    : '';
  return `${items}${kept}`;
}

/**
 * After a compaction: the file read back whole, so the summary cannot lose it. A file an older
 * Walnut let grow past the limit comes back as its first AGENT_MEMORY_MAX_CHARS (cut at a line
 * end) with a line saying it must be rewritten; the file itself is left as it is. '' when empty.
 */
export function agentMemoryAfterCompaction(task: Pick<Task, 'title'>, memory: AgentMemory | undefined): string {
  const text = memory?.text.trim();
  if (!text) return '';
  // At the last line end inside the limit, so no entry comes back half (a file of one long line: at the limit).
  const room = cutEnd(text, AGENT_MEMORY_MAX_CHARS);
  const nl = text.lastIndexOf('\n', room);
  const cut = nl > room / 2 ? nl : room;
  const shown = text.length > AGENT_MEMORY_MAX_CHARS
    ? `${text.slice(0, cut)}\n… (${text.length - cut} more characters; agent_memory_read reads the whole file)\n`
      + `It is ${text.length} characters, over its ${AGENT_MEMORY_MAX_CHARS}-character limit: rewrite it now with agent_memory_write mode replace, `
      + `under ${AGENT_MEMORY_MAX_CHARS} (${AGENT_MEMORY_ELSEWHERE}); until then every entry added to it is refused.`
    : text;
  const writer = agentMemoryWriterNote(memory);
  return `Your own MEMORY.md (for "${task.title}", yours only, not Walnut's global MEMORY.md): ${AGENT_MEMORY_IS}; agent_memory_write changes it.\n${writer ? `${writer}\n` : ''}${shown}`;
}
