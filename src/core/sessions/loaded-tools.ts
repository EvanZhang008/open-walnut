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
 * The leader also writes the names on the session's record (`mcpToolsCalled`, a leader field), once
 * per tool a session first calls: a host's own service answers the compaction hook from its copy
 * while the leader is away (2026-12-02 and 12-04: two readbacks made then named no tool, though the
 * leader's notes held the session's calls), and reads the names there.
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
/** The most tools the line says to load now, in one call: the ones called last. */
export const RELOAD_TOOLS_MAX = 12;
/**
 * The most further tools it only names, older ones, to load one by one before a first call
 * (2026-12-08: 3 of 7 refused calls right after a compaction were on tools the session had used,
 * ranked 17th, 30th and 45th by recency among 68, so beyond a line of 12). Bare names, so the
 * whole line stays near 1.4 KB.
 */
export const RELOAD_LATER_MAX = 48;
export const PER_SESSION_MAX = RELOAD_TOOLS_MAX + RELOAD_LATER_MAX;
const SESSIONS_MAX = 2_000;

const called = new Map<string, Map<string, number>>();
/** The sessions whose record this process wrote the names on. */
const rowWritten = new Set<string>();

/**
 * How long after a call the file is written. A stop writes it at once, and the record holds a session's new
 * tools, so only a crash loses this much, and of it the order of use. At 30 s the 300 KB file was written
 * 733 times in a day (2026-12-30).
 */
export const SAVE_AFTER_MS = 10 * 60_000;
let storeFile: string | undefined;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

async function save(): Promise<void> {
  saveTimer = null;
  if (!storeFile) return;
  try {
    const { writeTextFile } = await import('../../utils/fs.js');
    await writeTextFile(storeFile, JSON.stringify([...called].map(([sid, ops]) => [sid, [...ops]])));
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
  const first = !ops?.has(op);
  // Re-inserted, so the map stays in order of last use and the oldest session goes first.
  if (ops) called.delete(sid);
  else ops = new Map();
  ops.delete(op);
  ops.set(op, now);
  if (ops.size > PER_SESSION_MAX) ops.delete(ops.keys().next().value as string);
  called.set(sid, ops);
  if (called.size > SESSIONS_MAX) called.delete(called.keys().next().value as string);
  // Only the server that keeps the store (the leader) writes the record, and only for a tool new to the session.
  // Also once per session after a start: notes read back from the file may be on no record yet.
  if (storeFile && writeRow && (first || !rowWritten.has(sid))) {
    rowWritten.add(sid);
    if (rowWritten.size > SESSIONS_MAX * 2) rowWritten.clear();
    lastRowWrite = Promise.resolve(writeRow(sid, [...ops.keys()].reverse())).catch(() => {});
  }
  if (storeFile && !saveTimer) {
    saveTimer = setTimeout(() => { void save(); }, SAVE_AFTER_MS);
    saveTimer.unref?.();
  }
}

/**
 * How the names reach the session's record (loaded-tools-record.ts, set by the server that keeps the
 * store). Not imported here: the `walnut` CLI's fast bundle takes this file in through the op
 * executor, and the session store would bring the whole server with it.
 */
type RowWriter = (sid: string, names: string[]) => Promise<void> | void;
let writeRow: RowWriter | undefined;
let lastRowWrite: Promise<void> = Promise.resolve();
export function setRowWriter(fn: RowWriter | undefined): void { writeRow = fn; }
/** The record write the last call started, done or not needed. */
export const _rowWriteSettledForTesting = (): Promise<void> => lastRowWrite;

/** The tools the session called, the last one first, at most RELOAD_TOOLS_MAX + RELOAD_LATER_MAX. */
export function mcpToolsCalledBy(sid: string, fromRecord: readonly string[] = []): string[] {
  // This server's own notes first (they hold the order of use), then what the record names beyond them.
  const own = [...(called.get(sid)?.keys() ?? [])].reverse();
  const names = [...own, ...(Array.isArray(fromRecord) ? fromRecord : []).filter((op) => typeof op === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(op) && !own.includes(op))];
  return names.slice(0, RELOAD_TOOLS_MAX + RELOAD_LATER_MAX);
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
export function reloadToolsLine(sid: string, fromRecord: readonly string[] = []): string {
  const all = mcpToolsCalledBy(sid, fromRecord);
  if (!all.length) return `${DROPPED} Load each one again before you next call it: ToolSearch "select:${TOOL_PREFIX}<tool>".`;
  const now = all.slice(0, RELOAD_TOOLS_MAX);
  const later = all.slice(RELOAD_TOOLS_MAX);
  // Older tools are only named: loading dozens of schemas at once would fill the room the compaction freed.
  const earlier = later.length ? ` Used earlier, load each the same way (prefix ${TOOL_PREFIX}) before its first call: ${later.join(',')}.` : '';
  return `${DROPPED} Before you next need one of those you used, load them in one call: ToolSearch "select:${now.map((op) => TOOL_PREFIX + op).join(',')}"; any other one the same way before its first call.${earlier}`;
}

export function _resetLoadedToolsForTesting(): void {
  called.clear();
  rowWritten.clear();
  writeRow = undefined;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  storeFile = undefined;
}
