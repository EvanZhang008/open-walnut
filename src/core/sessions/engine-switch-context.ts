/**
 * What an engine switch carries into the new session: everything the old
 * session holds in its context RIGHT NOW. That is the latest compaction
 * summary, when there is one, plus every turn after it in full: messages, tool
 * calls, tool results. Nothing from before the last compaction beyond that
 * summary; the full transcript file (written beside it) holds the rest.
 *
 * The active context is read the harness's own way, never guessed:
 *  - Claude Code: the CLI's load chain (transcript-chain.ts computeCliLoadedChain,
 *    a port of the CLI's own leaf pick and parentUuid walk). A compact boundary
 *    has no parent, so the walk from the active leaf stops there: the chain IS
 *    what the CLI would load on a resume.
 *  - ACP engines: Walnut's own journal is the conversation (no compaction of ours).
 *
 * When it does not fit the target engine's window, the OLDEST turns after the
 * summary go first, and the text says how many (never a failed switch).
 */
import { cutQuote } from './user-words-readback.js';
import type { SessionHistoryMessage, SessionHistoryTool } from '../session-history.js';
import type { SessionRecord } from '../types.js';
import { engineCaps, isAcpEngine, resolveEngine } from '../agents/engine-registry.js';
import { log } from '../../logging/index.js';
import { noteTranscriptLinesParsed } from '../../providers/line-parse-count.js';
import { viaJudgingHost } from './host-history-reads.js';
import { readHostOf } from './session-row-owner.js';

/** The hint kind the carried context rides in (hints/hint-format.ts): display shows the user's words only. */
export const ENGINE_SWITCH_HINT = 'engine-switch';
/** A single tool result kept whole up to this (one huge file dump never eats the budget alone). */
export const CARRY_TOOL_RESULT_MAX = 60_000;
const CARRY_TOOL_INPUT_MAX = 20_000;
/**
 * The raw transcript read stays inside the reader's own ceiling (32 MB by default);
 * a bigger file falls back to the parsed history, which reads a bounded window.
 * Parsing costs about 3 ms per MB of the event loop (replica/host-history.ts), and
 * the line pass yields every 2000 lines, so one switch never stalls the server.
 */
async function maxTranscriptBytes(): Promise<number> {
  const { DaemonFileReader } = await import('../daemon-file-reader.js');
  return DaemonFileReader.maxReadBytes();
}
/** Share of the target window the carried context may take: the new session needs room to work. */
export const CARRY_WINDOW_SHARE = 0.6;

export interface ActiveContext {
  messages: SessionHistoryMessage[];
  /** The context starts at a compaction summary. */
  compacted: boolean;
  source: 'cli-chain' | 'acp-journal' | 'history' | 'history-cache';
  /** The old session's own transcript file (Claude Code's JSONL), when Walnut found it. */
  rawTranscriptPath?: string;
  /** Only the end of the transcript was read (it is over the read limit), and no compaction is in it: older turns are missing. */
  startCut?: boolean;
}

/** Yield to the event loop every so often: a long transcript is tens of MB. */
const tick = () => new Promise<void>((r) => setImmediate(r));

/**
 * The old session's active context as history rows. A CLI chain that cannot be
 * read falls back to the parsed history after the last compaction row (logged);
 * a history that cannot be read either throws (HistoryReadFailedError), so a
 * switch never carries an empty context in place of the real one.
 */
export async function readActiveContext(record: SessionRecord): Promise<ActiveContext> {
  const ctx = await viaJudgingHost(record.claudeSessionId, record.host, 'readActiveContext', [], () => readActiveContextHere(record));
  // A host whose Walnut is older than `startCut` does not say: not known to be whole is not whole.
  return ctx.source === 'history' && !ctx.compacted && ctx.startCut === undefined ? { ...ctx, startCut: true } : ctx;
}

async function readActiveContextHere(record: SessionRecord): Promise<ActiveContext> {
  if (engineCaps(record.engine).historySource === 'acp-journal') {
    const { readProviderSessionHistory } = await import('./session-lifecycle.js');
    const { messages, windowed } = await readProviderSessionHistory(record.claudeSessionId, record, record.host, true);
    return { messages, compacted: false, source: 'acp-journal', ...(windowed ? { startCut: true } : {}) };
  }
  try {
    const chain = await readClaudeChain(record);
    if (chain) return chain;
  } catch (err) {
    log.session.warn('engine switch: reading the CLI chain failed, using the parsed history', {
      sessionId: record.claudeSessionId, error: err instanceof Error ? err.message : String(err),
    });
  }
  const { readProviderSessionHistory } = await import('./session-lifecycle.js');
  const { messages } = await readProviderSessionHistory(record.claudeSessionId, record, record.host, true);
  const { isWindowedHistory } = await import('../session-history.js');
  const cut = lastCompactionIndex(messages);
  return { messages: cut >= 0 ? messages.slice(cut) : messages, compacted: cut >= 0, source: 'history', startCut: cut < 0 && isWindowedHistory(messages) };
}

/**
 * A session whose host cannot be reached (host-lost.ts): the conversation as Walnut last read
 * it, from its own copy (history-disk-cache.ts), after the last compaction. Nothing when it
 * holds none. Never reads the host.
 */
export async function readCachedContext(record: SessionRecord): Promise<ActiveContext> {
  const { readHistoryCache } = await import('../history-disk-cache.js');
  const cached = await readHistoryCache(record.claudeSessionId).catch(() => null);
  const messages = cached?.messages ?? [];
  const cut = lastCompactionIndex(messages);
  return { messages: cut >= 0 ? messages.slice(cut) : messages, compacted: cut >= 0, source: 'history-cache' };
}

function lastCompactionIndex(messages: readonly SessionHistoryMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'system' && messages[i].systemVariant === 'compact') return i;
  }
  return -1;
}

/**
 * The transcript where Claude Code keeps it for the session's folder, read directly; a search of
 * every project folder (fs.find) only when it is not there. The search took 49 s on a Mac with a
 * full ~/.claude/projects at load 136 (2026-11-05), and the user waits on a switch.
 */
async function readTranscriptBytes(record: SessionRecord, host: string): Promise<{ path: string; bytes: Buffer } | null> {
  const { DaemonFileReader } = await import('../daemon-file-reader.js');
  const reader = new DaemonFileReader(host);
  const max = await maxTranscriptBytes();
  const cwd = record.cwd ?? '';
  const { isSafeForProjectEncoding, remoteJsonlPath } = await import('../session-file-reader.js');
  // macOS keeps /tmp and /var under /private, and Claude Code names the folder by its real path.
  const cwds = cwd && isSafeForProjectEncoding(cwd) ? [cwd, ...(/^\/(tmp|var)(\/|$)/.test(cwd) ? [`/private${cwd}`] : [])] : [];
  for (const c of cwds) {
    const path = remoteJsonlPath(record.claudeSessionId, c, host);
    const bytes = await reader.readFileBytes(path, max).catch(() => null);
    if (bytes) return { path, bytes };
  }
  const { findTranscript } = await import('../transfer/daemon-transfer-client.js');
  const found = await findTranscript(host, record.claudeSessionId);
  if (found.kind !== 'one') return null;
  const bytes = await reader.readFileBytes(found.path, max);
  return bytes ? { path: found.path, bytes } : null;
}

/**
 * The words of tool calls the active context no longer holds (a compaction dropped them), by id, from the
 * session's whole transcript: a background command's text, a background subagent's prompt.
 */
export async function toolWords(record: SessionRecord, ids: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (engineCaps(record.engine).historySource === 'acp-journal') return out;
  const read = await readTranscriptBytes(record, readHostOf(record) ?? '__local__');
  for (const id of read ? ids : []) {
    for (let from = read!.bytes.indexOf(id); from >= 0; from = read!.bytes.indexOf(id, from + id.length)) {
      const start = read!.bytes.lastIndexOf(10, from) + 1;
      const end = read!.bytes.indexOf(10, from);
      const line = read!.bytes.subarray(start, end < 0 ? undefined : end).toString('utf8');
      let row: { message?: { content?: unknown } };
      try { noteTranscriptLinesParsed(1); row = JSON.parse(line); } catch { continue; }
      const blocks = Array.isArray(row?.message?.content) ? row.message.content as Array<{ type?: string; id?: string; input?: Record<string, unknown> }> : [];
      const words = blocks.find((b) => b?.type === 'tool_use' && b.id === id)?.input;
      const text = words?.command ?? words?.prompt;
      if (typeof text === 'string') { out.set(id, text); break; }
    }
    await tick();
  }
  return out;
}

async function readClaudeChain(record: SessionRecord): Promise<ActiveContext | null> {
  // A read through hosts/link.ts: the row's own name (session-row-owner.ts readHostOf).
  const host = readHostOf(record) ?? '__local__';
  const read = await readTranscriptBytes(record, host);
  if (!read) return null;
  const { bytes } = read;
  const found = { path: read.path };
  const rawLines = bytes.toString('utf8').split('\n');
  const parsed: Array<{ uuid?: string } & Record<string, unknown>> = [];
  const raws: string[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    if (i % 2000 === 1999) await tick();
    const raw = rawLines[i];
    if (!raw.trim()) continue;
    noteTranscriptLinesParsed(1);
    try { parsed.push(JSON.parse(raw)); raws.push(raw); } catch { /* a torn line: the CLI skips it too */ }
  }
  const { computeCliLoadedChain } = await import('../transcript-chain.js');
  const { chainUuids } = computeCliLoadedChain(parsed as never);
  if (chainUuids.size === 0) return { messages: [], compacted: false, source: 'cli-chain', rawTranscriptPath: found.path };
  const kept: string[] = [];
  let compacted = false;
  for (let i = 0; i < parsed.length; i++) {
    if (i % 5000 === 4999) await tick();
    const uuid = parsed[i].uuid;
    if (typeof uuid !== 'string' || !chainUuids.has(uuid)) continue;
    if (parsed[i].type === 'system' && parsed[i].subtype === 'compact_boundary') compacted = true;
    kept.push(raws[i]);
  }
  const { parseSessionMessages } = await import('../session-history.js');
  const messages = parseSessionMessages(kept.join('\n'), { toolResultMaxAll: CARRY_TOOL_RESULT_MAX });
  return { messages, compacted, source: 'cli-chain', rawTranscriptPath: found.path };
}

// ── Rendering ──

/** A token estimate that does not undercount: CJK is about a token a character, the rest about 3.5 characters. */
export function estimateTokens(text: string): number {
  let cjk = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if ((c >= 0x3000 && c <= 0x9fff) || (c >= 0xac00 && c <= 0xd7af) || (c >= 0xf900 && c <= 0xfaff) || c >= 0x20000) cjk++;
  }
  return Math.ceil(cjk + (text.length - cjk) / 3.5);
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n[... ${text.length - max} more characters cut]` : text;
}

function renderTool(tool: SessionHistoryTool): string {
  const input = JSON.stringify(tool.input ?? {}, null, 1);
  const parts = [`[tool call: ${tool.name}${tool.isError ? ' (failed)' : ''}]`, cut(input === '{}' ? '' : input, CARRY_TOOL_INPUT_MAX)].filter(Boolean);
  const result = tool.result;
  if (result !== undefined && result !== '') {
    const more = tool.resultChars && tool.resultChars > result.length ? `\n[... ${tool.resultChars - result.length} more characters cut]` : '';
    parts.push(`[tool result]\n${result}${more}`);
  }
  return parts.join('\n');
}

function renderRow(m: SessionHistoryMessage, switchHints = true): string {
  if (m.role === 'system') {
    return m.systemVariant === 'compact'
      ? '[The conversation was compacted here. The summary below stands for everything before it.]'
      : `[${m.text.trim()}]`;
  }
  // A row the CLI says nobody typed (another session's mail, a /loop's prompt fired again) is not the
  // user saying it again: the next engine reads who a line is from by this label alone.
  const who = m.role !== 'user' ? 'Assistant'
    : m.injected ? 'Context (not typed by the user)'
      : m.agentOrigin ? 'Sent to the session (not typed by the user)' : 'User';
  const parts = [`### ${who}`];
  // The context an earlier switch carried in is part of that session's context
  // (a round trip keeps everything); Walnut's other per-message hints are not.
  if (switchHints) for (const hint of m.hints ?? []) if (hint.kind === ENGINE_SWITCH_HINT) parts.push(hint.text);
  const text = m.text.trim();
  if (text) parts.push(text);
  for (const tool of m.tools ?? []) parts.push(renderTool(tool));
  return parts.join('\n');
}

/** Each turn starts at a message the user typed; what comes before the first one (the summary) is the head. */
function splitTurns(messages: readonly SessionHistoryMessage[]): { head: SessionHistoryMessage[]; turns: SessionHistoryMessage[][] } {
  const head: SessionHistoryMessage[] = [];
  const turns: SessionHistoryMessage[][] = [];
  for (const m of messages) {
    if (m.role !== 'system' && !m.text.trim() && !(m.tools?.length)) continue;
    const startsTurn = m.role === 'user' && !m.injected;
    if (startsTurn) turns.push([m]);
    else if (turns.length === 0) head.push(m);
    else turns[turns.length - 1].push(m);
  }
  return { head, turns };
}

/**
 * A session's OWN turns as one text, without the context an engine switch carried
 * into it: what a resumed earlier session missed (engine-switch-resume.ts).
 */
export async function renderOwnTurns(messages: readonly SessionHistoryMessage[]): Promise<{ text: string; turns: number }> {
  const { turns } = splitTurns(messages);
  const out: string[] = [];
  for (let i = 0; i < turns.length; i++) {
    if (i % 50 === 49) await tick();
    out.push(turns[i].map((m) => renderRow(m, false)).join('\n\n'));
  }
  return { text: out.join('\n\n'), turns: turns.length };
}

export interface CarriedContext {
  text: string;
  carriedTurns: number;
  /** Oldest turns after the summary left out to fit the target window. */
  trimmedTurns: number;
  tokens: number;
  budgetTokens: number;
}

export interface CarryMeta {
  fromEngine: string;
  fromModel?: string;
  toEngine: string;
  transcriptPath?: string;
  /** The old session's own transcript file, kept where its engine wrote it. */
  rawTranscriptPath?: string;
  compacted: boolean;
  /** The new session runs in another folder of the same host than the earlier one (a transfer to another directory). */
  folder?: { from?: string; to: string };
  /** The new session starts from this handoff brief instead of the turns (a transfer's brief mode, transfer/brief.ts). */
  brief?: string;
  /** A move to another host (task_move): the hosts, and what of the work came along. */
  move?: {
    fromHost: string; toHost: string; fromCwd?: string; cwd: string; work: string[]; steps: string[];
    /** Claude Code's own records of the folder that came along, and what did not (transfer/engine-records.ts). */
    records?: string[];
    /** The old host could not be reached (host-lost.ts): nothing was copied, and the conversation is
     *  Walnut's own copy (`cached`), else only what Walnut recorded of the task (`recorded`). */
    lost?: { error: string; cached?: boolean; recorded?: string };
  };
}

/**
 * The carried context as one text: a short header, the summary (when compacted),
 * then every turn in order. Turns that do not fit `budgetTokens` are left out
 * oldest first; the summary is kept (only its own head is cut when it alone is too big).
 */
export async function renderCarriedContext(
  messages: readonly SessionHistoryMessage[], meta: CarryMeta, budgetTokens: number,
): Promise<CarriedContext> {
  const { head, turns } = splitTurns(messages);
  const headText = head.map((m) => renderRow(m)).join('\n\n');
  const rendered: string[] = [];
  for (let i = 0; i < turns.length; i++) {
    if (i % 50 === 49) await tick();
    rendered.push(turns[i].map((m) => renderRow(m)).join('\n\n'));
  }
  const costs = rendered.map(estimateTokens);
  const fixed = 400; // the header and the notes
  let headKept = headText;
  let budget = budgetTokens - fixed - estimateTokens(headText);
  if (budget < 0) {
    // The summary alone is over: keep its newest part.
    const share = Math.max(0, budgetTokens - fixed) / Math.max(1, estimateTokens(headText));
    headKept = `[... the start of the summary was cut to fit]\n${headText.slice(Math.floor(headText.length * (1 - share)))}`;
    budget = 0;
  }
  let first = rendered.length;
  for (let i = rendered.length - 1; i >= 0; i--) {
    if (costs[i] > budget) break;
    budget -= costs[i];
    first = i;
  }
  // The newest turn always goes, cut to the budget, so the new engine knows where things stand.
  const kept = rendered.slice(first);
  if (kept.length === 0 && rendered.length > 0) {
    const last = rendered[rendered.length - 1];
    const room = Math.max(2000, Math.floor((budgetTokens - fixed) * 3));
    kept.push(last.length > room ? `[... the start of this turn was cut to fit]\n${last.slice(last.length - room)}` : last);
    first = rendered.length - 1;
  }
  const trimmedTurns = first;
  const from = `${engineCaps(meta.fromEngine as never).displayName}${meta.fromModel ? ` (${meta.fromModel})` : ''}`;
  const folder = meta.folder ? ` You run in ${meta.folder.to}${meta.folder.from ? `; the earlier session ran in ${meta.folder.from}` : ''}.` : '';
  const sameEngine = engineCaps(meta.fromEngine as never).id === engineCaps(meta.toEngine as never).id;
  const situation = meta.move
    ? `This task moved from ${meta.move.fromHost} to ${meta.move.toHost}: same task, same conversation, and you are its session now, on ${meta.move.toHost} in ${meta.move.cwd}. `
      + `${meta.move.fromCwd ? `The earlier session ran in ${meta.move.fromCwd} there. ` : ''}`
    : sameEngine
      ? `This task goes on in a new session: same task, same conversation, and you are its session now.${folder} `
      : `The user switched this task from ${from} to ${engineCaps(meta.toEngine as never).displayName}. You take the conversation over.${folder} `;
  const lines: string[] = [
    situation + (meta.brief
      ? 'The user chose to start you from a handoff brief: below is that brief of the earlier conversation, not its turns. '
      : `Below is everything the earlier session had in its context, ${meta.compacted ? 'its compaction summary and then every turn after it' : 'every turn'}, in order (the newest last). `)
      + 'Continue from where it stands; do not redo work it already did. The user\'s new message, when there is one, follows the context.',
  ];
  if (meta.move?.lost) {
    const lost = meta.move.lost;
    lines.push(`${meta.move.fromHost} could not be reached (${lost.error}), so nothing of its work was copied: its task directory, commits and uncommitted changes stay on it. `
      + 'Walnut stopped the earlier session there; that host ends its process when it reconnects. '
      + (lost.cached
        ? 'The conversation below is Walnut\'s own copy, as it last read it: the newest turns may be missing. '
        : `Walnut holds no copy of the earlier conversation.${lost.recorded ? ` What it recorded of the task: ${lost.recorded}` : ''} `)
      + `Work in ${meta.move.cwd}. When the old host answers again, Walnut brings what stayed there into a folder of its own in the task directory here and tells you. Until then, check what the task needs from it before redoing it, and tell the user what stayed there.`);
    // An org node's records from this machine's standby copy of them (engine-switch.ts lostCopy).
    if (meta.move.records?.length) lines.push(...meta.move.records);
  } else if (meta.move) {
    lines.push(meta.move.work.length
      ? `Its own work came along and is set up here: ${meta.move.work.join(' ')}`
      : 'It had no work of its own to carry (no repository in its task directory with anything a remote lacks).');
    lines.push('Paths in the conversation below name the old host; the same work lives at the places above now. Work only there: the old host\'s copies stay as a backup, never edit them.');
    if (meta.move.steps.length) lines.push(`Set up what the move could not, first:\n${meta.move.steps.join('\n\n')}`);
    if (meta.move.records?.length) lines.push(...meta.move.records);
  }
  if (trimmedTurns > 0 && !meta.brief) {
    lines.push(`${trimmedTurns} older turn${trimmedTurns === 1 ? '' : 's'} after the summary did not fit your context window and ${trimmedTurns === 1 ? 'is' : 'are'} left out here.`);
  }
  if (meta.transcriptPath) lines.push(`The full transcript, from the very start, is at ${meta.transcriptPath}; read it (newest part first) when you need something older.`);
  if (meta.rawTranscriptPath) lines.push(`The earlier session's own transcript file is still at ${meta.rawTranscriptPath}.`);
  lines.push('Paths, branches and results in it are from this same task; check live state before relying on it.');
  if (meta.brief) {
    const text = `${lines.join(' ')}\n\n## Handoff brief\n\n${meta.brief}`;
    return { text, carriedTurns: 0, trimmedTurns: 0, tokens: estimateTokens(text), budgetTokens };
  }
  const body = [headKept, ...(trimmedTurns > 0 ? [`[${trimmedTurns} older turn${trimmedTurns === 1 ? '' : 's'} left out here]`] : []), ...kept]
    .filter((p) => p.trim());
  const text = `${lines.join(' ')}\n\n${body.length ? body.join('\n\n') : '[The earlier session held no conversation yet.]'}`;
  return { text, carriedTurns: kept.length, trimmedTurns, tokens: estimateTokens(text), budgetTokens };
}

/**
 * The second tier's context (a move whose new session forks the old transcript, engine-records.ts `resumed`): the
 * conversation is the session's own, so only where it is now and what came along is said, never the turns again.
 */
export function renderResumedMoveContext(messages: readonly SessionHistoryMessage[], move: NonNullable<CarryMeta['move']>, o: { transcriptPath?: string; copyAsOf?: string } = {}): CarriedContext {
  const lines = [
    `This task moved from ${move.fromHost} to ${move.toHost}: same task, and the conversation above is its own, continued from a copy of the earlier session's transcript. `
      + `You are its session now, on ${move.toHost} in ${move.cwd}.${move.fromCwd ? ` The earlier session ran in ${move.fromCwd} there.` : ''}`,
    ...(move.lost
      ? [`${move.fromHost} could not be reached (${move.lost.error}), so nothing of its work was copied: its task directory, commits and uncommitted changes stay on it. `
        + `The conversation above is the standby's copy of the earlier session's transcript, as of ${o.copyAsOf ? `its newest entry at ${o.copyAsOf}` : 'its last batch'}: it holds every turn Walnut had, but a turn after that may be missing. `
        + `Work in ${move.cwd}. When the old host answers again, Walnut brings what stayed there into a folder of its own in the task directory here and tells you. Until then, check what the task needs from it before redoing it, and tell the user what stayed there.`]
      : [move.work.length
        ? `Its own work came along and is set up here: ${move.work.join(' ')}`
        : 'It had no work of its own to carry (no repository in its task directory with anything a remote lacks).',
      'Paths in the conversation above name the old host; the same work lives at the places above now. Work only there: the old host\'s copies stay as a backup, never edit them.']),
    ...(move.steps.length ? [`Set up what the move could not, first:\n${move.steps.join('\n\n')}`] : []),
    ...(move.records ?? []),
    ...(o.transcriptPath ? [`The task's whole transcript as text is at ${o.transcriptPath}.`] : []),
    'Check live state before relying on what the conversation says of files, branches or processes.',
  ];
  const text = lines.join(' ');
  const tokens = estimateTokens(text);
  return { text, carriedTurns: splitTurns(messages).turns.length, trimmedTurns: 0, tokens, budgetTokens: tokens };
}

// Antigravity runs Gemini 4 (a 1,048,576-token window).
const DEFAULT_WINDOWS: Record<string, number> = { codex: 258_000, antigravity: 1_048_576, gemini: 1_000_000 };
const CLAUDE_DEFAULT_WINDOW = 200_000;
const OTHER_DEFAULT_WINDOW = 128_000;

/**
 * The target engine's context window, as well as Walnut can know it before the
 * session exists: a window a session of that engine and model on that host
 * reported, else the model id's own marker (Claude's `[1m]`), else the
 * engine's documented default.
 */
export async function targetWindowTokens(
  engine: string, model: string | undefined, host: string, earlier: readonly SessionRecord[],
): Promise<number> {
  const target = resolveEngine(engine as never);
  const same = earlier
    .filter((r) => resolveEngine(r.engine) === target && (r.host || '__local__') === (host || '__local__') && r.modelMaxWindow)
    .filter((r) => !model || model === 'default' || (r.cliModel || r.model || r.acpModel) === model)
    .sort((a, b) => (b.lastActiveAt ?? '').localeCompare(a.lastActiveAt ?? ''))[0];
  if (same?.modelMaxWindow) return Math.min(same.modelMaxWindow, same.autoCompactAt ?? Infinity);
  let named: number | undefined;
  try {
    // A window the CLI reported for this model (on this host, else any), else its name's estimate.
    const { knownModelWindow } = await import('../../providers/context-window.js');
    const known = model ? knownModelWindow(host || '__local__', model) : null;
    if (known && !known.estimate) return known.window;
    named = known?.window;
  } catch { /* defaults below */ }
  // What the task's sessions of that model reported on another host, before a guess: a moved session that
  // names no model runs the default one again, and its name says nothing (its real window can be five times it).
  const elsewhere = earlier
    .filter((r) => resolveEngine(r.engine) === target && r.modelMaxWindow && (model && model !== 'default' ? (r.cliModel || r.model || r.acpModel) === model : !r.cliModel || r.cliModel === 'default'))
    .sort((a, b) => (b.lastActiveAt ?? '').localeCompare(a.lastActiveAt ?? ''))[0];
  if (elsewhere?.modelMaxWindow) return Math.min(elsewhere.modelMaxWindow, elsewhere.autoCompactAt ?? Infinity);
  if (!isAcpEngine(target)) return named ?? CLAUDE_DEFAULT_WINDOW;
  return DEFAULT_WINDOWS[target] ?? OTHER_DEFAULT_WINDOW;
}

/** The words every owed line carries, so the next switch reads one back (review: a second switch lost it). */
const OWED_MARK = 'got no answer before the switch';
const OWED_END = '". Answer it now.';

/**
 * The words of the user's last message when the session never answered it: its turn failed (an
 * error row after it) or this switch cut it (`turnCut`). A switch with no message of its own runs no
 * turn, so these words sat in the carried context unanswered (2026-11-24: three messages to a Pi
 * session whose every turn failed waited nine hours). Not owed: an answer after them, a turn the
 * user stopped himself (no error, not cut by the switch), a local slash command, or a last user row
 * that is not a person's (a notice, another task's mail). An owed line of an earlier switch whose
 * own turn failed again is owed still: its quoted words come back.
 */
export async function unansweredPersonWords(messages: readonly SessionHistoryMessage[], opts: { turnCut?: boolean } = {}): Promise<string | undefined> {
  const { personTextOf, transcriptSentBy } = await import('./transcript-sent-by.js');
  let failed = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'assistant' && m.text.trim()) return undefined;
    if (m.role === 'system' && m.systemVariant === 'error') { failed = true; continue; }
    if (m.role !== 'user') continue;
    const again = owedWordsOf(m.text);
    if (again !== undefined) return failed || opts.turnCut ? again : undefined;
    // The history row carries its line's origin (`agentOrigin`): another session's mail is never a person's.
    if (transcriptSentBy(m) !== 'person') continue;
    const words = (personTextOf(m.text) ?? m.text).trim();
    if (!words || /^\/[\w:-]+(\s|$)/.test(words)) continue;
    return failed || opts.turnCut ? words : undefined;
  }
  return undefined;
}

/** The words an owed line quotes, or undefined when `text` is not one. */
export function owedWordsOf(text: string): string | undefined {
  const at = text.indexOf(OWED_MARK);
  if (at < 0) return undefined;
  const start = text.indexOf(': "', at);
  const end = text.lastIndexOf(OWED_END);
  if (start < 0 || end <= start) return undefined;
  return text.slice(start + 3, end).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

/**
 * The line that runs the new session's turn for those words, framed as Walnut's (never the user's).
 * `carried`: the conversation rides above it; without it (a failed start replaced) there is none.
 */
export async function owedLine(words: string, carried: boolean, opts: { hostLost?: boolean } = {}): Promise<string> {
  const { frameAsWalnut } = await import('./send-frame.js');
  // Whole as far as a paste goes: with no conversation above, this line is all the new session has of it.
  const quoted = cutQuote(words, 12_000, `walnut tools call open_items '{"words":"all"}' reads it whole`);
  const where = carried ? 'in the conversation above ' : '';
  // Off a host that could not be reached, the failed turn's earlier steps may have run there.
  const why = opts.hostLost
    ? 'the earlier session\'s turn failed, and its machine could not be reached, so some of its steps may already have run there: check which before doing them again'
    : 'the earlier session\'s turn failed or was stopped';
  return frameAsWalnut(`The user's last message ${where}${OWED_MARK} (${why}): "${quoted}${OWED_END}`, 'engine-switch');
}
