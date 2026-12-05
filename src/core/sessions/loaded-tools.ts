/**
 * The Walnut MCP tools a session called, so that right after a compaction it is told which to load
 * again, in one ToolSearch call.
 *
 * Walnut's MCP tools load on demand (src/mcp/tools.ts: no `anthropic/alwaysLoad`). A compaction
 * drops every schema the session had loaded; the session still remembers the tools and calls one
 * from memory, and Claude Code refuses that call ("This tool's input schema was not in your prompt
 * when you called it"). 2026-12-02: 248 such calls in three days of one host's transcripts, 232 of
 * them after a compaction, 186 on a tool the session had loaded before it.
 *
 * Kept in the server's memory, and in one small file so a restart keeps it (startLoadedToolsStore:
 * written at most every SAVE_AFTER_MS, read once at start, never awaited by a call).
 * Both of a session's MCP mounts reach it the same way: the op executor marks each request of an
 * MCP tool call with the tool's name (MCP_TOOL_HEADER), whether the call came through a host's
 * gateway or from the mount Main, the VPs and the asks run, and the request logger notes it here.
 * A `walnut` CLI call carries no mark: it loads no schema.
 */

/** On each request of an op a session called as an MCP tool: the tool's name. A label, it grants nothing. */
export const MCP_TOOL_HEADER = 'x-walnut-mcp-tool';
const SID_HEADER = 'x-walnut-caller-sid';

/** The server's name in Claude Code's MCP config: its tools are `mcp__walnut__<op>`. */
const TOOL_PREFIX = 'mcp__walnut__';
/** The most tools the line names: the ones called last. */
export const RELOAD_TOOLS_MAX = 12;
const PER_SESSION_MAX = 40;
const SESSIONS_MAX = 2_000;

const called = new Map<string, Map<string, number>>();

/** How long after a call the file is written: a restart loses at most this much. */
export const SAVE_AFTER_MS = 30_000;
let storeFile: string | undefined;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

async function save(): Promise<void> {
  saveTimer = null;
  if (!storeFile) return;
  try {
    const fs = await import('node:fs/promises');
    const rows = [...called].map(([sid, ops]) => [sid, [...ops]]);
    await fs.mkdir((await import('node:path')).dirname(storeFile), { recursive: true });
    await fs.writeFile(`${storeFile}.tmp`, JSON.stringify(rows));
    await fs.rename(`${storeFile}.tmp`, storeFile);
  } catch { /* best effort: the line then names what was called since the restart */ }
}

/** The server's start: what the last run noted is read back, and calls from now on are saved. */
export async function startLoadedToolsStore(file: string): Promise<void> {
  storeFile = file;
  try {
    const rows = JSON.parse(await (await import('node:fs/promises')).readFile(file, 'utf8')) as Array<[string, Array<[string, number]>]>;
    // Calls noted since the start stay newer than what the file holds.
    const since = new Map(called);
    called.clear();
    for (const [sid, ops] of rows.slice(-SESSIONS_MAX)) {
      if (typeof sid === 'string' && Array.isArray(ops)) called.set(sid, new Map(ops.filter((o) => typeof o?.[0] === 'string' && typeof o?.[1] === 'number').slice(-PER_SESSION_MAX)));
    }
    for (const [sid, ops] of since) for (const [op, at] of ops) noteMcpToolCall(sid, op, at);
  } catch { /* no file yet, or one that does not read: start empty */ }
}

/** The server's stop: what is noted is written now. */
export async function stopLoadedToolsStore(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer);
  await save();
  storeFile = undefined;
}

/** A session's call of `op` through its MCP tools. */
export function noteMcpToolCall(sid: string | undefined, op: string, now = Date.now()): void {
  if (!sid || !op) return;
  let ops = called.get(sid);
  // Re-inserted, so the map stays in order of last use and the oldest session goes first.
  if (ops) called.delete(sid);
  else ops = new Map();
  ops.delete(op);
  ops.set(op, now);
  if (ops.size > PER_SESSION_MAX) ops.delete(ops.keys().next().value as string);
  called.set(sid, ops);
  if (called.size > SESSIONS_MAX) called.delete(called.keys().next().value as string);
  if (storeFile && !saveTimer) {
    saveTimer = setTimeout(() => { void save(); }, SAVE_AFTER_MS);
    saveTimer.unref?.();
  }
}

/** The tools the session called, the last one first, at most RELOAD_TOOLS_MAX. */
export function mcpToolsCalledBy(sid: string): string[] {
  return [...(called.get(sid)?.keys() ?? [])].reverse().slice(0, RELOAD_TOOLS_MAX);
}

/** A request's headers read: the session's MCP tool call noted, when they name one. */
export function noteMcpToolRequest(headers: Record<string, string | string[] | undefined>, now = Date.now()): void {
  const tool = headers[MCP_TOOL_HEADER];
  const sid = headers[SID_HEADER];
  if (typeof tool === 'string' && typeof sid === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(tool)) noteMcpToolCall(sid.trim(), tool, now);
}

/** What every compaction's restatement says of on-demand tools, whether or not the server knows which the session used. */
const DROPPED = 'Tools: the compaction dropped the schemas of the on-demand tools you had loaded, and a call before its schema is loaded fails.';

/**
 * The line a compaction's restatement carries: the tools the session called, as one query, and that
 * any other one is loaded before its call. A session the server noted no call of (its calls were
 * before a restart that lost them, or it used none) still reads that the schemas are gone
 * (2026-12-05: 9 of 39 refused calls came after a readback with no line, 5 on a tool it did not name).
 */
export function reloadToolsLine(sid: string): string {
  const ops = mcpToolsCalledBy(sid);
  if (!ops.length) return `${DROPPED} Load each one again before you next call it: ToolSearch "select:${TOOL_PREFIX}<tool>".`;
  return `${DROPPED} Before you next need one of those you used, load them in one call: ToolSearch "select:${ops.map((op) => TOOL_PREFIX + op).join(',')}"; any other one the same way before its first call.`;
}

export function _resetLoadedToolsForTesting(): void {
  called.clear();
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  storeFile = undefined;
}
