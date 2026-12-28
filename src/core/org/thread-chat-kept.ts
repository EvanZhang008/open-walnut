/**
 * His messages a turn end kept as chat (experiment threads_chat_first, thread-chat-first.ts
 * leaveAsChat): their provisional thread is removed, so nothing on the node's threads says he wrote
 * them, and the Threads benchmark would count a day with fewer messages than he sent. Each one is kept
 * here by its id, its time and a mark of its words (never the words), per node, in `WALNUT_HOME/org/thread-chat-kept.json`,
 * for the benchmark's `chat` count (thread-benchmark-rules.ts dayCounts). A message the turn's one card
 * took is on that card, so it is counted there and never written here.
 *
 * Its own small file, not a field of the node's threads: the Threads database keeps one row per thread
 * and rebuilds a node as `{ version, taskId, threads }` on every load and in its read cache, and the
 * JSON normalizer drops any other top-level field, so an older release that rewrites a node's file
 * would drop it, and the file wins when it is read back in (threads-backend.ts). An older release
 * never reads this file. It is written right after the write that removed the threads, so a crash
 * between the two loses that end's entries only, never counts one twice; the benchmark leaves out an
 * id still on a thread anyway.
 *
 * Bounded: CHAT_KEPT_DAYS days back from each write (the benchmark counts today, yesterday and seven
 * days before, its rows kept after), at most CHAT_KEPT_MAX per node, the newest kept.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { updateJsonFile } from '../../utils/fs.js';
import { readJsonFileShaped } from '../../utils/json-kept.js';

export const CHAT_KEPT_DAYS = 8;
export const CHAT_KEPT_MAX = 500;
const DAY_MS = 24 * 3_600_000;

/** One message of his kept as chat: its id and when he sent it. An older release drops the rest: `key` (2026-12-27), chatKeyOf its words; `req` and `sid` (2026-12-28), its number on this node and the session it was sent to, by which a later line answers it (thread-chat-back.ts). */
export interface ChatKept { id: string; at: string; key?: string; req?: number; sid?: string }
/** A mark of a message's words, never the words: what finds when he sent the one a chat row holds (its own time is when the CLI took it; thread-elsewhere.ts hisWordsOn). */
export const chatKeyOf = (text: string): string => createHash('sha256').update(text.normalize('NFKC').replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 16);
export interface ChatKeptFile { version: 1; nodes: Record<string, ChatKept[]> }

export const chatKeptPath = (): string => path.join(WALNUT_HOME, 'org', 'thread-chat-kept.json');

const isEntry = (v: unknown): v is ChatKept => {
  const e = v as Partial<ChatKept> | null;
  return !!e && typeof e === 'object' && typeof e.id === 'string' && !!e.id && typeof e.at === 'string' && Number.isFinite(Date.parse(e.at));
};

/** The file as read: anything that is not an entry is left out. Pure. */
export function normalizeChatKept(raw: unknown): ChatKeptFile {
  const nodes: Record<string, ChatKept[]> = {};
  const r = raw && typeof raw === 'object' ? (raw as { nodes?: unknown }).nodes : undefined;
  if (r && typeof r === 'object' && !Array.isArray(r)) {
    for (const [node, list] of Object.entries(r)) {
      const kept = Array.isArray(list) ? list.filter(isEntry).map((e) => ({ id: e.id, at: e.at, ...(typeof e.key === 'string' ? { key: e.key } : {}), ...(Number.isInteger(e.req) ? { req: e.req } : {}), ...(typeof e.sid === 'string' ? { sid: e.sid } : {}) })) : [];
      if (kept.length) nodes[node] = kept;
    }
  }
  return { version: 1, nodes };
}

/** `list` bounded at `now`: each id once, none older than CHAT_KEPT_DAYS, oldest first, at most CHAT_KEPT_MAX (the newest). Pure. */
export function boundChatKept(list: readonly ChatKept[], now: number): ChatKept[] {
  const from = now - CHAT_KEPT_DAYS * DAY_MS;
  const byId = new Map<string, ChatKept>();
  for (const e of list) if (Date.parse(e.at) >= from) byId.set(e.id, e);
  return [...byId.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(-CHAT_KEPT_MAX);
}

/** Keep `entries` for `taskId`, and bound every node's list (a node gone quiet loses its old ones too). One write under the file's lock. */
export async function noteChatKept(taskId: string, entries: readonly ChatKept[], now = Date.now()): Promise<void> {
  if (!entries.length) return;
  await updateJsonFile<unknown>(chatKeptPath(), null, (raw) => {
    const file = normalizeChatKept(raw);
    file.nodes[taskId] = [...(file.nodes[taskId] ?? []), ...entries];
    for (const [node, list] of Object.entries(file.nodes)) {
      const kept = boundChatKept(list, now);
      if (kept.length) file.nodes[node] = kept; else delete file.nodes[node];
    }
    return file;
  });
}

/** His messages of `taskId` kept as chat, as stored. A file that cannot be read reads as none. Never throws. */
export async function readChatKept(taskId: string): Promise<readonly ChatKept[]> {
  const file = await readJsonFileShaped(chatKeptPath(), null, normalizeChatKept).catch(() => normalizeChatKept(null));
  return file.nodes[taskId] ?? [];
}
