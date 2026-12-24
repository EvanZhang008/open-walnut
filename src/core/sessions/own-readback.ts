/**
 * What Main or a VP keeps across conversations, read back at the start of every new conversation
 * and after every compaction: its own MEMORY.md, the index of its skills, and its recent work in
 * its Threads. 2026-11-08, the user, after the OpenMausBot report: "we can first learn to use the
 * memory and skill system from that for each VP". A bot there sees its memory, its skills' index
 * and one line per other recent conversation at the start of every session and again after a
 * compaction; a Walnut node saw its MEMORY.md only after a compaction, last in a hook text of
 * 9,500 characters, where the cut took it first, and nothing of it in a new conversation.
 *
 * Delivery: Claude Code's own SessionStart hook (src/providers/own-readback-hook.ts), sources
 * `startup` (a new conversation, never a resume of one) and `compact`, so no message carries it and
 * it costs nothing per turn. It is a hook of its own beside open_items, because the CLI's limit
 * (HOOK_CONTEXT_MAX) holds per hook: checked 2026-11-08 on CLI 2.1.312, two SessionStart hooks of
 * 8,500 characters each both reached the model whole.
 *
 * The spawn adds that hook only to a prompt carrying OWN_READBACK_MARK (the role line saying so),
 * and for such a session the compaction's open_items leaves MEMORY.md out, so the file comes once.
 * An older prompt a resume replays gets neither: it keeps reading MEMORY.md in open_items.
 */
import type { Task } from '../types.js';
import { screenDocumentForPrompt } from '../memory-safety.js';
import { agentMemoryAfterCompaction } from './agent-memory.js';
import { readNodeMemory } from '../artifacts/node-memory.js';
import { HOOK_CONTEXT_MAX } from './open-items.js';
import { FROM_THE_USER_FILE } from './agent-memory-limits.js';

import { OWN_READBACK_MARK, ownReadbackEnabled } from './own-readback-mark.js';

export { OWN_READBACK_MARK, ownReadbackEnabled };

export type OwnReadbackHook = 'startup' | 'compact';

/** This session was spawned with the own-readback hook: its compaction readback leaves MEMORY.md to it. */
export function ownReadbackHooked(record: { appliedAppendSystemPrompt?: string }, env: NodeJS.ProcessEnv = process.env): boolean {
  return ownReadbackEnabled(env) && (record.appliedAppendSystemPrompt ?? '').includes(OWN_READBACK_MARK);
}

const isNode = (task: Pick<Task, 'org_role'>): boolean => task.org_role === 'main' || task.org_role === 'lead';

/** The block for a task's session; '' when it keeps nothing yet (the hook then injects nothing). */
export async function ownReadbackText(task: Task, hook: OwnReadbackHook, now = Date.now(), opts: { wordsPointer?: boolean } = {}): Promise<string> {
  if (task.phase === 'COMPLETE' || !ownReadbackEnabled()) return '';
  const parts: string[] = [];
  // A session whose hook has no command for the user's moved words is told, first, where they are and to read them.
  const pointer = opts.wordsPointer ? await movedWordsPointer(task) : '';
  if (pointer) parts.push(pointer);
  const memory = agentMemoryAfterCompaction(task, await readNodeMemory(task.id).catch(() => undefined));
  if (memory) parts.push(screenDocumentForPrompt(memory, 'agent MEMORY.md'));
  const { listAgentSkills, agentSkillsIndex } = await import('./agent-skills.js');
  const [own, org] = await Promise.all([
    listAgentSkills('own', task.id).catch(() => []),
    isNode(task) ? listAgentSkills('org', task.id).catch(() => []) : Promise.resolve([]),
  ]);
  const skills = agentSkillsIndex(own, org);
  if (skills) parts.push(skills);
  const { threadsOnNow } = await import('../org/keeps-threads.js');
  // Its recent work is read from its Threads: none while they are off as a whole (the experiment threads).
  if (isNode(task) && threadsOnNow()) {
    const { readThreads } = await import('../org/threads-store.js');
    const { recentWorkLines, recentWorkText } = await import('../org/recent-work.js');
    const threads = await readThreads(task.id).catch(() => null);
    const { entryInputsFor } = await import('../org/thread-group-fields.js');
    const recent = threads ? recentWorkText(recentWorkLines(threads.threads, now, undefined, await entryInputsFor(task.id)), now) : '';
    if (recent) parts.push(screenDocumentForPrompt(recent, 'recent work'));
  }
  if (!parts.length) return '';
  const head = hook === 'startup'
    ? 'Walnut reads back what you keep across conversations, at the start of this new one:'
    : 'Walnut reads back what you keep across conversations, after this compaction:';
  const text = [head, ...parts].join('\n\n');
  return fitOwn(text, threadsOnNow());
}

/** One line naming the moved lines of FROM_THE_USER_FILE and the read that shows them; '' when there are none. */
async function movedWordsPointer(task: Task): Promise<string> {
  const { readMemoryFile } = await import('./memory-folder.js');
  const file = await readMemoryFile(task.id, FROM_THE_USER_FILE).catch(() => null);
  const n = file && !file.shared ? file.text.split('\n').filter((l) => /^\s*[-*|]\s/.test(l)).length : 0;
  return n ? `Walnut moved ${n} kept line${n === 1 ? '' : 's'} of your MEMORY.md, the user's own words among them, to ${FROM_THE_USER_FILE} for room: they are his rules. Read them now: agent_memory_read {"file":"${FROM_THE_USER_FILE}"}.` : '';
}

/**
 * The user's words Walnut moved out of MEMORY.md for room (FROM_THE_USER_FILE, agent-memory.ts moveOverflow),
 * read back in a hook of its own (own-readback-hook.ts), so a new or compacted conversation holds them as it
 * holds the file: they are his rules, and the start read only MEMORY.md (2026-12-17 audit: the Walnut VP had
 * 6 KB of them there, read by nothing). Past what a hook may add, the newest stay (the file's end) and the
 * line says where the earlier ones are. '' when there are none.
 */
export async function ownWordsReadbackText(task: Task, hook: OwnReadbackHook): Promise<string> {
  if (task.phase === 'COMPLETE' || !ownReadbackEnabled()) return '';
  const { readMemoryFile } = await import('./memory-folder.js');
  const file = await readMemoryFile(task.id, FROM_THE_USER_FILE).catch(() => null);
  const words = file && !file.shared ? file.text.trim() : '';
  if (!words) return '';
  const head = `The lines Walnut moved out of your MEMORY.md for room (${FROM_THE_USER_FILE} in your memory folder), word for word, read back ${hook === 'startup' ? 'at the start of this new conversation' : 'after this compaction'}: the user's own words among them are his rules; a line marked "(by ...)" is that writer's.`;
  const body = screenDocumentForPrompt(words, FROM_THE_USER_FILE);
  const text = `${head}\n\n${body}`;
  if (text.length <= HOOK_CONTEXT_MAX) return text;
  const lead = `${head}\n(The earliest are cut here: agent_memory_read {"file":"${FROM_THE_USER_FILE}"} reads them all, and names its earlier parts.)\n\n`;
  const room = HOOK_CONTEXT_MAX - lead.length;
  // Never half a character: a cut that lands inside a surrogate pair moves past it.
  let from = body.length - room;
  if (/[\udc00-\udfff]/.test(body[from] ?? '')) from++;
  const tail = body.slice(from);
  const start = tail.indexOf('\n');
  return `${lead}${start >= 0 && start < room / 2 ? tail.slice(start + 1) : tail}`;
}

/** Within what a hook may add, cut at a line end, saying where the rest is. */
function fitOwn(text: string, threads = true): string {
  if (text.length <= HOOK_CONTEXT_MAX) return text;
  const tail = `\n\n(Cut here: agent_memory_read${threads ? ', agent_skill_read and thread_list' : ' and agent_skill_read'} read the rest.)`;
  const room = HOOK_CONTEXT_MAX - tail.length;
  const end = text.lastIndexOf('\n', room);
  return `${text.slice(0, end > room / 2 ? end : room).trimEnd()}${tail}`;
}
