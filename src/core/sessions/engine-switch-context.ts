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
 * When it does not fit the target engine's window, the OLDEST messages after the
 * summary go first, and the text says how many turns (never a failed switch).
 *
 * What the new session is told of what it holds is always true: a conversation that could not be
 * read back to its start says so (`missing`), and so does a transcript file (transcript-pointer.ts).
 */
import { cutQuote } from './user-words-readback.js';
import type { SessionHistoryMessage, SessionHistoryTool } from '../session-history.js';
import type { SessionEngine, SessionRecord } from '../types.js';
import { engineCaps, isAcpEngine, resolveEngine } from '../agents/engine-registry.js';
import { log } from '../../logging/index.js';
import { noteTranscriptLinesParsed } from '../../providers/line-parse-count.js';
import { readChainBackwards, transcriptLinesOf, type BackLine } from './transcript-back-read.js';
import { endWithin, estimateTokens } from './token-estimate.js';
import { fileSizeText, transcriptPointer, withoutFullTranscriptClaim } from './transcript-pointer.js';
import { parseHinted } from '../hints/hint-format.js';
import { sentBySomebody, transcriptSentBy } from './transcript-sent-by.js';
import { viaJudgingHost } from './host-history-reads.js';
import { readHostOf } from './session-row-owner.js';

/** The hint kind the carried context rides in (hints/hint-format.ts): display shows the user's words only. */
export const ENGINE_SWITCH_HINT = 'engine-switch';
/** A single tool result kept whole up to this (one huge file dump never eats the budget alone). */
export const CARRY_TOOL_RESULT_MAX = 60_000;
const CARRY_TOOL_INPUT_MAX = 20_000;
/**
 * A transcript within the reader's own ceiling (32 MB by default) is read whole; a larger one from
 * its end back to the latest compaction or its first line (transcript-back-read.ts), holding no
 * more than that ceiling, for at most this many times it and this long.
 */
const BACK_READ_CEILINGS = 8;
const BACK_READ_DEADLINE_MS = 45_000;
/** Share of the target window the carried context may take: the new session needs room to work. */
const CARRY_WINDOW_SHARE = 0.6;
/** GPT models spend about two thirds of the tokens Claude does on the same text (measured; at most 0.79 over code, JSON, logs and Chinese). */
const GPT_TOKENS_PER_CLAUDE_TOKEN = 0.8;

/** What the carried context may weigh, as estimateTokens counts it (Claude's tokens), to fit `engine`'s window of `windowTokens`. */
export function carryBudget(engine: SessionEngine | undefined, windowTokens: number): number {
  return Math.floor((windowTokens * CARRY_WINDOW_SHARE) / (resolveEngine(engine) === 'codex' ? GPT_TOKENS_PER_CLAUDE_TOKEN : 1));
}

export interface ActiveContext {
  messages: SessionHistoryMessage[];
  /** The context starts at a compaction summary. */
  compacted: boolean;
  source: 'cli-chain' | 'acp-journal' | 'history' | 'history-cache';
  /** The old session's own transcript file (Claude Code's JSONL), when Walnut found it. */
  rawTranscriptPath?: string;
  /** The oldest part of that context could not be read: `messages` begins inside it. Sizes when known. */
  missing?: { skippedBytes?: number; totalBytes?: number };
  /** `history` only: that read was of the whole file. A host of an older Walnut never says it, and may have read only the end. */
  wholeHistory?: true;
}

/** The most characters of rows one context holds: many times any budget, and within what a host may answer (host-history-answer.ts). */
const CONTEXT_MAX_CHARS = 24_000_000;

/** `ctx` within CONTEXT_MAX_CHARS: its oldest messages after the summary go first, and it says so. */
async function withinAnswer(ctx: ActiveContext): Promise<ActiveContext> {
  let chars = 0;
  for (let i = ctx.messages.length - 1; i >= 0; i--) {
    if (i % 200 === 199) await tick();
    chars += JSON.stringify(ctx.messages[i]).length;
    if (chars <= CONTEXT_MAX_CHARS) continue;
    const summary = ctx.compacted ? ctx.messages.slice(0, Math.min(2, i)) : [];
    return { ...ctx, messages: [...summary, ...ctx.messages.slice(i + 1)], missing: ctx.missing ?? {} };
  }
  return ctx;
}

/** Yield to the event loop every so often: a long transcript is tens of MB. */
const tick = () => new Promise<void>((r) => setImmediate(r));
/** The tokens weighed between two ticks: a conversation of millions of characters takes tens of milliseconds each time. */
const WEIGH_PER_TICK = 100_000;

/** What `parts` weigh together, off the loop in between. */
async function weigh(parts: readonly string[]): Promise<number> {
  let tokens = 0;
  let since = 0;
  for (const part of parts) {
    const cost = estimateTokens(part) + 1; // the blank line after it
    tokens += cost;
    if ((since += cost) > WEIGH_PER_TICK) { since = 0; await tick(); }
  }
  return tokens;
}

/**
 * The old session's active context as history rows. A CLI chain that cannot be
 * read falls back to the parsed history after the last compaction row (logged);
 * a history that cannot be read either throws (HistoryReadFailedError), so a
 * switch never carries an empty context in place of the real one.
 */
export async function readActiveContext(record: SessionRecord): Promise<ActiveContext> {
  const ctx = await viaJudgingHost(record.claudeSessionId, record.host, 'readActiveContext', [], async () => withinAnswer(await readActiveContextHere(record)));
  // One that begins at a compaction holds all there is; any other read of the parsed history must have said so.
  return ctx.source === 'history' && !ctx.compacted && !ctx.wholeHistory && !ctx.missing ? { ...ctx, missing: {} } : ctx;
}

async function readActiveContextHere(record: SessionRecord): Promise<ActiveContext> {
  if (engineCaps(record.engine).historySource === 'acp-journal') {
    const { readProviderSessionHistory } = await import('./session-lifecycle.js');
    const { messages, windowed } = await readProviderSessionHistory(record.claudeSessionId, record, record.host, true);
    return { messages, compacted: false, source: 'acp-journal', ...(windowed ? { missing: {} } : {}) };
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
  const cut = lastCompactionIndex(messages);
  // Past the reader's ceiling this read is a tail window: whole only when a compaction lies in it.
  const { isWindowedHistory } = await import('../session-history.js');
  const missing = !isWindowedHistory(messages) ? { wholeHistory: true as const } : cut < 0 ? { missing: {} } : {};
  return { messages: cut >= 0 ? messages.slice(cut) : messages, compacted: cut >= 0, source: 'history', ...missing };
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
 * every project folder (fs.find) only when it is not there. That search can take tens of seconds
 * when ~/.claude/projects is large and the machine is busy, and an engine switch blocks on it.
 */
async function readTranscriptLines(record: SessionRecord, host: string): Promise<{ path: string; size: number; lines: BackLine[]; skippedBytes: number } | null> {
  const { DaemonFileReader } = await import('../daemon-file-reader.js');
  const reader = new DaemonFileReader(host);
  const max = DaemonFileReader.maxReadBytes();
  const cwd = record.cwd ?? '';
  const { isSafeForProjectEncoding, remoteJsonlPath } = await import('../session-file-reader.js');
  const readAt = async (path: string) => {
    const size = (await reader.stat(path))?.size;
    if (size === undefined) return null;
    if (size <= max) {
      const bytes = await reader.readFileBytes(path, max);
      return bytes && { path, size, lines: await transcriptLinesOf(bytes), skippedBytes: 0 };
    }
    const t0 = Date.now();
    const back = await readChainBackwards(reader, path, size, { keepBytes: max, readBytes: max * BACK_READ_CEILINGS, deadlineMs: BACK_READ_DEADLINE_MS });
    log.session.info('engine switch: a transcript over the read ceiling was read from its end', {
      sessionId: record.claudeSessionId, host, fileSize: size, lines: back.lines.length, skippedBytes: back.skippedBytes, ms: Date.now() - t0,
    });
    return { path, size, ...back };
  };
  // macOS keeps /tmp and /var under /private, and Claude Code names the folder by its real path.
  const cwds = cwd && isSafeForProjectEncoding(cwd) ? [cwd, ...(/^\/(tmp|var)(\/|$)/.test(cwd) ? [`/private${cwd}`] : [])] : [];
  for (const c of cwds) {
    const read = await readAt(remoteJsonlPath(record.claudeSessionId, c, host)).catch(() => null);
    if (read) return read;
  }
  const { findTranscript } = await import('../transfer/daemon-transfer-client.js');
  const found = await findTranscript(host, record.claudeSessionId);
  return found.kind === 'one' ? readAt(found.path) : null;
}

/**
 * The words of tool calls the active context no longer holds (a compaction dropped them), by id, from the
 * session's transcript: a background command's text, a background subagent's prompt. Of one too large to
 * read whole, a call before the part that is read has none.
 */
export async function toolWords(record: SessionRecord, ids: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (engineCaps(record.engine).historySource === 'acp-journal') return out;
  const lines = ids.length ? (await readTranscriptLines(record, readHostOf(record) ?? '__local__'))?.lines ?? [] : [];
  noteTranscriptLinesParsed(lines.length);
  for (const id of ids) {
    for (const { raw, line } of lines) {
      if (!raw.includes(id)) continue;
      const content = (line.message as { content?: unknown } | undefined)?.content;
      const blocks = Array.isArray(content) ? content as Array<{ type?: string; id?: string; input?: Record<string, unknown> }> : [];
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
  const read = await readTranscriptLines(record, host);
  if (!read) return null;
  noteTranscriptLinesParsed(read.lines.length);
  const missing = read.skippedBytes > 0 ? { missing: { skippedBytes: read.skippedBytes, totalBytes: read.size } } : {};
  return { ...await activeChainMessages(read.lines), source: 'cli-chain', rawTranscriptPath: read.path, ...missing };
}

/** The rows of the chain the CLI would load from these transcript lines, and whether it starts at a compaction. */
export async function activeChainMessages(lines: readonly BackLine[]): Promise<Pick<ActiveContext, 'messages' | 'compacted'>> {
  const { computeCliLoadedChain } = await import('../transcript-chain.js');
  const { chainUuids } = computeCliLoadedChain(lines.map((l) => l.line));
  if (chainUuids.size === 0) return { messages: [], compacted: false };
  const kept: string[] = [];
  const takenAt = new Set<string>();
  let compacted = false;
  for (let i = 0; i < lines.length; i++) {
    if (i % 5000 === 4999) await tick();
    const { raw, line } = lines[i];
    if (typeof line.uuid !== 'string' || !chainUuids.has(line.uuid)) continue;
    if (line.type === 'system' && line.subtype === 'compact_boundary') compacted = true;
    kept.push(midTurnTake(line, takenAt) ?? raw);
  }
  const { parseSessionMessages } = await import('../session-history.js');
  // `startsMidFile`: a message sent while the session worked is in the chain only as the attachment
  // that handed it to the model; the queue line the parser pairs it with has no uuid, so it is never
  // on the chain. The parser then makes its row from the attachment alone.
  const messages = parseSessionMessages(kept.join('\n'), { toolResultMaxAll: CARRY_TOOL_RESULT_MAX, startsMidFile: true });
  return { messages, compacted };
}

/**
 * The attachment that handed the model a message sent mid-turn, rewritten when the parser could not
 * tell it from another: its row is named by the time it was queued, so one with no time of its own
 * takes its line's, and one queued in the same millisecond as another takes the next free one.
 */
function midTurnTake(line: BackLine['line'], takenAt: Set<string>): string | undefined {
  const att = line.attachment as { type?: string; timestamp?: unknown } | undefined;
  if (line.type !== 'attachment' || att?.type !== 'queued_command') return undefined;
  const own = typeof att.timestamp === 'string' ? att.timestamp : undefined;
  let at = own ?? line.timestamp ?? new Date(0).toISOString();
  for (let ms = Date.parse(at); takenAt.has(at) && Number.isFinite(ms);) at = new Date(++ms).toISOString();
  takenAt.add(at);
  return at === own ? undefined : JSON.stringify({ ...line, attachment: { ...att, timestamp: at } });
}

// ── Rendering ──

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

const LABEL = { user: '### User', assistant: '### Assistant', context: '### Context (not typed by the user)', sent: '### Sent to the session (not typed by the user)' } as const;
const COMPACTED_NO_SUMMARY = '[The conversation was compacted here. The summary it left could not be read.]';
const COMPACTED_LINE = '[The conversation was compacted here. The summary below stands for everything before it.]';

/** One row as text. The context an earlier switch carried in is not in it: that is pieces of its own (piecesOf). */
function renderRow(m: SessionHistoryMessage): string {
  if (m.role === 'system') {
    return m.systemVariant === 'compact'
      ? COMPACTED_LINE
      : `[${m.text.trim()}]`;
  }
  // A row the CLI says nobody typed (another session's mail, a /loop's prompt fired again) is not the
  // user saying it again: the next engine reads who a line is from by this label alone.
  const parts: string[] = [m.role !== 'user' ? LABEL.assistant : opensNoTurn(m) ? LABEL.context : m.agentOrigin ? LABEL.sent : LABEL.user];
  const text = m.text.trim();
  if (text) parts.push(text);
  for (const tool of m.tools ?? []) parts.push(renderTool(tool));
  return parts.join('\n');
}

/** A user row that is no message: context put in front of one, or a line the CLI wrote itself (the interrupt marker, a skill's text). */
const opensNoTurn = (m: SessionHistoryMessage): boolean => !!m.injected || transcriptSentBy(m) === 'cli';

/** Each turn starts at a message sent into the session; what comes before the first one (the summary) is the head. */
function splitTurns(messages: readonly SessionHistoryMessage[]): { head: SessionHistoryMessage[]; turns: SessionHistoryMessage[][] } {
  const head: SessionHistoryMessage[] = [];
  const turns: SessionHistoryMessage[][] = [];
  for (const m of messages) {
    if (m.role !== 'system' && !m.text.trim() && !(m.tools?.length)) continue;
    const startsTurn = m.role === 'user' && !opensNoTurn(m);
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
    out.push(turns[i].map(renderRow).join('\n\n'));
  }
  return { text: out.join('\n\n'), turns: turnCount(messages) };
}

/** How many turns `messages` hold, whoever began them. */
export const turnsIn = (messages: readonly SessionHistoryMessage[]): number => splitTurns(messages).turns.length;

/** How many messages a person or another task sent in `messages`: the turns somebody asked for. */
export function turnCount(messages: readonly SessionHistoryMessage[]): number {
  return messages.filter((m) => m.role === 'user' && !!m.text.trim() && sentBySomebody(m)).length;
}

/** How many turns the context an earlier switch carried holds (`text`: its hint blocks, as they wait for a message). */
export function carriedTurnsIn(text: string): number {
  return parseHinted(text).hints.filter((h) => h.kind === ENGINE_SWITCH_HINT)
    .reduce((n, h) => n + carriedPieces(h.text).filter((p) => p.startsTurn).length, 0);
}

/** Whether `messages` hold anything a person or the model said. */
export const holdsConversation = (messages: readonly SessionHistoryMessage[]): boolean =>
  messages.some((m) => (m.role === 'user' || m.role === 'assistant') && (!!m.text.trim() || !!m.tools?.length || !!m.hints?.length));

/** One message of the conversation as text, the unit the budget keeps or drops. */
interface Piece {
  text: string;
  /** A turn begins here: someone's message to the session. */
  startsTurn: boolean;
  /** A compaction's line and its summary: they stand for everything before them, so they are kept when older messages go. */
  stays: boolean;
}

/**
 * Marks which of `pieces` always stay: a compaction's line, and the context right after it (its summary). Nothing else
 * is. A line whose summary is not there says that instead of pointing at one.
 */
function keepSummaries(pieces: Piece[]): Piece[] {
  pieces.forEach((p, i) => {
    if (!p.text.startsWith(COMPACTED_LINE)) return;
    const summary = pieces[i + 1];
    if (summary?.text.startsWith(`${LABEL.context}\n`)) p.stays = summary.stays = true;
    else p.text = COMPACTED_NO_SUMMARY;
  });
  return pieces;
}

/**
 * Where one message ends and the next begins in a rendered conversation: at renderRow's own labels, each on a line of
 * its own. Not at a blank line before them: a hint read back from a transcript has none left (hint-format.ts parseHinted).
 */
const PIECE_STARTS = [...Object.values(LABEL).map((l) => `${l}\n`), COMPACTED_LINE];
function splitPieces(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) {
    if (!PIECE_STARTS.some((s) => text.startsWith(s, at + 1))) continue;
    out.push(text.slice(from, at).trimEnd());
    from = at + 1;
  }
  out.push(text.slice(from));
  return out;
}

/**
 * The context an earlier switch or move carried in, as the messages it holds. It rides one message
 * (that session's first), so counted with it the whole conversation before the move was one turn,
 * the oldest one: the first to go when the next move was over the budget, all of it at once.
 */
function carriedPieces(text: string): Piece[] {
  return splitPieces(text).map((part, i) => ({
    text: i === 0 && !part.startsWith('### ') ? `${LABEL.context}\n${part}` : part,
    startsTurn: part.startsWith(`${LABEL.user}\n`) || part.startsWith(`${LABEL.sent}\n`),
    stays: false,
  }));
}

async function piecesOf(messages: readonly SessionHistoryMessage[], unread?: string): Promise<Piece[]> {
  const { head, turns } = splitTurns(messages);
  const pieces: Piece[] = head.map((m) => ({ text: renderRow(m), startsTurn: false, stays: false }));
  for (let i = 0; i < turns.length; i++) {
    if (i % 50 === 49) await tick();
    turns[i].forEach((m, at) => {
      // The context an earlier switch carried in is part of that session's context
      // (a round trip keeps everything); Walnut's other per-message hints are not.
      const carried = (m.hints ?? []).filter((h) => h.kind === ENGINE_SWITCH_HINT);
      for (const hint of carried) pieces.push(...carriedPieces(withoutFullTranscriptClaim(hint.text)));
      if (carried.length === 0 || m.text.trim() || m.tools?.length) pieces.push({ text: renderRow(m), startsTurn: at === 0, stays: false });
    });
  }
  for (const hint of unread ? parseHinted(unread).hints : []) {
    if (hint.kind === ENGINE_SWITCH_HINT) pieces.push(...carriedPieces(withoutFullTranscriptClaim(hint.text)));
  }
  return keepSummaries(pieces);
}

/** The newest part of `piece` that takes about `tokens`, under the piece's own label. */
function newestPart(piece: Piece, tokens: number): Piece {
  const label = /^### .*\n/.exec(piece.text)?.[0] ?? '';
  const body = piece.text.slice(label.length);
  const tail = endWithin(body, tokens);
  if (tail === body) return piece;
  return { ...piece, text: `${label}[... the start of this message was cut to fit]\n${tail}` };
}
/** A message that does not fit whole goes in part when at least this many tokens are left for it. */
const PART_MIN_TOKENS = 500;
/** The newest messages that go along after a summary, as they were. */
const BRIEF_NEWEST_TOKENS = 20_000;

export interface CarriedContext {
  text: string;
  /** Turns the text holds, the oldest of them maybe without its start. */
  carriedTurns: number;
  /** Oldest turns after the summary left out to fit the target window. */
  trimmedTurns: number;
  /** The text does not hold all of the context: turns were left out or cut, or its start could not be read. */
  partial?: boolean;
  tokens: number;
  budgetTokens: number;
}

export interface CarryMeta {
  fromEngine: string;
  fromModel?: string;
  toEngine: string;
  transcriptPath?: string;
  /** What that transcript file does not hold, one phrase each (engine-switch-io.ts writeTaskTranscript). */
  transcriptGaps?: string[];
  /** The old session's own transcript file, kept where its engine wrote it. */
  rawTranscriptPath?: string;
  compacted: boolean;
  /** A context an earlier switch left that the session never read, as its next message would have held it: part of the conversation. */
  unread?: string;
  /** The context could not be read back to its start (ActiveContext). */
  missing?: ActiveContext['missing'];
  /** The new session runs in another folder of the same host than the earlier one (a transfer to another directory). */
  folder?: { from?: string; to: string };
  /** The new session starts from this summary and the newest messages (handoff-summary.ts); `asked`: someone chose it, else it did not fit whole. */
  brief?: {
    text: string; by: 'session' | 'walnut'; asked?: boolean;
    /** Turns it was not written from (transfer/brief.ts), and `byModel: false`: no summary, only the newest part. */
    omittedTurns?: number; byModel?: boolean;
  };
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

/** What the new session is told its summary is: who wrote it, and what it was not written from. */
function briefHeader(b: NonNullable<CarryMeta['brief']>): string {
  const why = b.asked ? 'You were set to start from a summary of the earlier conversation, not from all of it. ' : 'The earlier conversation was too long to come along whole. ';
  if (b.byModel === false) return `${why}No summary of it could be written, so below is only its newest part. `;
  const from = b.by === 'session' ? 'the earlier session itself before it stopped'
    : b.omittedTurns ? `Walnut from its first message and its newest part (${b.omittedTurns} turn${b.omittedTurns === 1 ? '' : 's'} between them ${b.omittedTurns === 1 ? 'is' : 'are'} not in it)` : 'Walnut from the conversation\'s text';
  return `${why}Below is a summary of it, written by ${from}, then its newest messages as they were. `;
}

/**
 * The carried context as one text: a short header, the summary (when compacted),
 * then every message in order. Messages that do not fit `budgetTokens` are left out
 * oldest first; the summary is kept (only its own head is cut when it alone is too big).
 */
export async function renderCarriedContext(
  messages: readonly SessionHistoryMessage[], meta: CarryMeta, budgetTokens: number,
): Promise<CarriedContext> {
  const pieces = await piecesOf(messages, meta.unread);
  const staying = pieces.filter((p) => p.stays);
  const rest = pieces.filter((p) => !p.stays);
  const headText = staying.map((p) => p.text).join('\n\n');
  const fixed = 1_000; // the header and the notes
  let headKept = headText;
  let budget = budgetTokens - fixed - estimateTokens(headText);
  const summaryCut = budget < 0;
  if (summaryCut) {
    // The summary alone is over: keep its newest part.
    headKept = `[... the start of the summary was cut to fit]\n${endWithin(headText, budgetTokens - fixed)}`;
    budget = 0;
  }
  let first = rest.length;
  let since = 0;
  while (first > 0) {
    const cost = estimateTokens(rest[first - 1].text) + 1;
    if (cost > budget) break;
    budget -= cost;
    first--;
    if ((since += cost) > WEIGH_PER_TICK) { since = 0; await tick(); }
  }
  const kept = rest.slice(first);
  // The message that did not fit goes in part: the newest one always, so the new engine knows where things stand.
  const room = kept.length === 0 ? Math.max(PART_MIN_TOKENS, budget) : budget;
  const inPart = first > 0 && room >= PART_MIN_TOKENS;
  if (inPart) kept.unshift(newestPart(rest[--first], room - 20));
  const starts = (from: number, to: number) => rest.slice(from, to).filter((p) => p.startsTurn).length;
  // What is kept begins inside a turn when its first message starts none and one started before it.
  const inside = first < rest.length && !rest[first].startsTurn && starts(0, first) > 0;
  const carriedTurns = starts(first, rest.length) + (inside ? 1 : 0);
  const trimmedTurns = starts(0, rest.length) - carriedTurns;
  const cutTurn = carriedTurns > 0 && (inside || (inPart && starts(first, first + 1) > 0));
  // Anything left out at all: a long stretch of work with no turn of its own in it counts too.
  const leftOut = first > 0 || inPart || summaryCut;
  // Off a lost host Walnut may hold no copy of the conversation at all.
  const noCopy = !!meta.move?.lost && !meta.move.lost.cached && pieces.length === 0;
  const partial = !meta.brief && (leftOut || !!meta.missing || noCopy);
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
    situation + (meta.brief ? briefHeader(meta.brief) : noCopy
      ? 'Nothing of the earlier conversation could be brought along. '
      : partial
        ? `Below is the newest part of what the earlier session had in its context${staying.length ? ', after its compaction summary' : ''}, in order (the newest last). `
        : `Below is everything the earlier session had in its context, ${staying.length ? 'its compaction summary and then every turn after it' : 'every turn'}, in order (the newest last). `)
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
    lines.push(`${trimmedTurns} older turn${trimmedTurns === 1 ? '' : 's'}${staying.length ? ' after the summary' : ''} did not fit your context window and ${trimmedTurns === 1 ? 'is' : 'are'} left out here.`);
  }
  if (cutTurn && !meta.brief) lines.push('The oldest turn below is without its start, which did not fit.');
  else if (leftOut && trimmedTurns === 0 && !meta.brief) lines.push(`${first > 0 ? 'The oldest part of it' : 'The start of its summary'} did not fit your context window and is left out here.`);
  // A session that wrote its own summary knew all of it, whatever could be read here.
  if (meta.missing && meta.brief?.by !== 'session') {
    const { skippedBytes, totalBytes } = meta.missing;
    lines.push(`The earlier session's own transcript file is too large to read whole${skippedBytes && totalBytes
      ? `: its oldest ${fileSizeText(skippedBytes)} of ${fileSizeText(totalBytes)} were not read`
      : ': only its end was read'}, so ${meta.brief ? 'the brief knows nothing of' : 'nothing here is from'} before that. `
      + 'Never take the oldest thing you see here for the start of the conversation.');
  }
  if (meta.transcriptPath) lines.push(transcriptPointer(meta.transcriptPath, meta.transcriptGaps));
  if (meta.rawTranscriptPath) lines.push(`The earlier session's own transcript file is still at ${meta.rawTranscriptPath}.`);
  lines.push('Paths, branches and results in it are from this same task; check live state before relying on it.');
  if (meta.brief) {
    // In the form of a compaction, so the next move keeps the summary when it has to cut (keepSummaries).
    const summary = `${COMPACTED_LINE}\n\n${LABEL.context}\n${meta.brief.text}`;
    let room = Math.min(BRIEF_NEWEST_TOKENS, budgetTokens - fixed - estimateTokens(summary));
    let from = rest.length;
    while (from > 0 && estimateTokens(rest[from - 1].text) < room) room -= estimateTokens(rest[--from].text) + 1;
    const newest = rest.slice(from);
    if (from > 0 && room >= PART_MIN_TOKENS) newest.unshift(newestPart(rest[--from], room - 20));
    const text = [lines.join(' '), summary, ...newest.map((p) => p.text)].join('\n\n');
    return { text, carriedTurns: starts(from, rest.length), trimmedTurns: 0, tokens: estimateTokens(text), budgetTokens };
  }
  const body = [headKept, ...(meta.missing ? ['[What came before this could not be read]'] : []), ...(trimmedTurns > 0 ? [`[${trimmedTurns} older turn${trimmedTurns === 1 ? '' : 's'} left out here]`] : []), ...kept.map((p) => p.text)]
    .filter((p) => p.trim());
  const parts = [lines.join(' '), ...(body.length ? body : ['[The earlier session held no conversation yet.]'])];
  return { text: parts.join('\n\n'), carriedTurns, trimmedTurns, ...(partial ? { partial: true as const } : {}), tokens: await weigh(parts), budgetTokens };
}

/**
 * The second tier's context (a move whose new session forks the old transcript, engine-records.ts `resumed`): the
 * conversation is the session's own, so only where it is now and what came along is said, never the turns again.
 */
export function renderResumedMoveContext(messages: readonly SessionHistoryMessage[], move: NonNullable<CarryMeta['move']>, o: { transcriptPath?: string; transcriptGaps?: string[]; copyAsOf?: string } = {}): CarriedContext {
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
    ...(o.transcriptPath ? [transcriptPointer(o.transcriptPath, o.transcriptGaps)] : []),
    'Check live state before relying on what the conversation says of files, branches or processes.',
  ];
  const text = lines.join(' ');
  const tokens = estimateTokens(text);
  return { text, carriedTurns: turnsIn(messages), trimmedTurns: 0, tokens, budgetTokens: tokens };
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
  const reported = (r: Readonly<SessionRecord>): boolean => !!r.modelMaxWindow && resolveEngine(r.engine) === target && (r.host || '__local__') === (host || '__local__')
    && (!model || model === 'default' || (r.cliModel || r.model || r.acpModel) === model);
  const newest = (rows: ReadonlyArray<Readonly<SessionRecord>>) => rows.filter(reported).sort((a, b) => (b.lastActiveAt ?? '').localeCompare(a.lastActiveAt ?? ''))[0];
  // The task's own sessions first, else any on that host: a model picked by its family's name ("opus")
  // says nothing of its window, and a task new to a host read 200K for a model that runs with 1M there,
  // so a move carried a fifth of what fits.
  const { sessionRowsWhere } = await import('../session-tracker.js');
  const same = newest(earlier) ?? (model && model !== 'default' ? newest(await sessionRowsWhere(reported).catch(() => [])) : undefined);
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
const OWED_MARKS = { none: 'got no answer before the switch', half: 'was still being answered at the switch' } as const;
/** How it ends: alone it is the turn; above a message of the user's own, which may change or drop it, it is one of two. */
const OWED_ENDS = {
  alone: '". Answer it now.',
  next: '". It still waits for its answer: give that as well as the answer to the message under this note, unless that message changes or drops it.',
} as const;

/**
 * The words of the user's last message (or messages) when the session never answered them: its turn failed (an
 * error row after it) or this switch cut it (`turnCut`). Without the owed line these
 * words sit in the carried context unanswered: a switch with no message runs no turn (2026-11-24:
 * three messages to a Pi session whose every turn failed waited nine hours), and one with a message
 * answers that message alone (2026-12-31: two switches back to back, the first's words went silent). Not owed: an answer after them, a turn the
 * user stopped himself (no error, not cut by the switch), a local slash command, or a last user row
 * that is not a person's (a notice, another task's mail). An owed line of an earlier switch whose
 * own turn failed again is owed still: its quoted words come back, with what the user typed under it.
 * Several turns in a row that each failed are owed together, oldest first.
 */
export async function unansweredPersonWords(messages: readonly SessionHistoryMessage[], opts: { turnCut?: boolean } = {}): Promise<string | undefined> {
  return (await owedWords(messages, opts))?.words;
}

/**
 * The same, with the `rows` that said them, and `half` when the newest turn had begun its answer as the switch cut it. Asked for (`cutHalf`) only
 * beside a message of the user's own, which alone would be answered; with none the panel asks for the next message.
 */
export async function owedWords(messages: readonly SessionHistoryMessage[], opts: { turnCut?: boolean; cutHalf?: boolean } = {}): Promise<{ words: string; half: boolean; rows: SessionHistoryMessage[] } | undefined> {
  const { personTextOf } = await import('./transcript-sent-by.js');
  const owed: string[] = [];
  const rows: SessionHistoryMessage[] = [];
  // How the turn now looked at ended without an answer: it failed, or (the newest one only) the switch cut it.
  let unanswered = !!opts.turnCut;
  let inCutTurn = unanswered && !!opts.cutHalf;
  let half = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'assistant' && m.text.trim()) {
      if (!inCutTurn) break;
      half = true;
      continue;
    }
    if (m.role === 'system' && m.systemVariant === 'error') { unanswered = true; continue; }
    if (m.role !== 'user') continue;
    const again = owedWordsOf(m.text);
    // The history row carries its line's origin (`agentOrigin`): another session's mail is never a person's.
    const sentBy = transcriptSentBy(m);
    const typed = sentBy === 'person' ? (personTextOf(m.text) ?? (again === undefined ? m.text : '')).trim() : '';
    const own = /^\/[\w:-]+(\s|$)/.test(typed) ? '' : typed;
    if (again === undefined && !own) {
      // The cut turn was a notice's or another task's: what it had said answers nobody's words before it.
      if (sentBy !== 'cli') { inCutTurn = false; half = false; }
      continue;
    }
    if (!unanswered) break;
    owed.unshift([again, own].filter(Boolean).join('\n\n'));
    rows.unshift(m);
    // Each turn before it is owed only for a failure of its own: one the user stopped is not.
    unanswered = false;
    inCutTurn = false;
  }
  return owed.length ? { words: owed.join('\n\n'), half, rows } : undefined;
}

/** The words an owed line quotes, or undefined when `text` is not one. */
export function owedWordsOf(text: string): string | undefined {
  const at = Math.max(...Object.values(OWED_MARKS).map((mark) => text.indexOf(mark)));
  if (at < 0) return undefined;
  const start = text.indexOf(': "', at);
  const end = Math.max(...Object.values(OWED_ENDS).map((e) => text.lastIndexOf(e)));
  if (start < 0 || end <= start) return undefined;
  return text.slice(start + 3, end).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

/** Why words got no answer, or not a whole one. */
const owedWhy = (opts: { hostLost?: boolean; half?: boolean }): string => (opts.hostLost
  // Off a host that could not be reached, the failed turn's earlier steps may have run there.
  ? 'the earlier session\'s turn failed, and its machine could not be reached, so some of its steps may already have run there: check which before doing them again'
  : opts.half ? 'the switch stopped that turn part way: go on from what it had said' : 'the earlier session\'s turn failed or was stopped');

/**
 * Those words with no newer message of the user's: they are the new session's first message, as the user's own, and this
 * goes in the switch's hint block above them. The next switch finds them unanswered as any message of the user's.
 */
export const owedNote = (opts: { hostLost?: boolean; half?: boolean } = {}): string =>
  `The message under this note is the user's last one in the conversation above, which ${OWED_MARKS[opts.half ? 'half' : 'none']} (${owedWhy(opts)}). Answer it now.`;

/**
 * The line that names those words beside a newer message of the user's (`next`), which stands under it as they typed it, or
 * to a session an agent starts: framed as Walnut's (never the user's). `half`: the answer had begun. `carried`: the
 * conversation rides above it; without it (a failed start replaced) there is none.
 */
export async function owedLine(words: string, carried: boolean, opts: { hostLost?: boolean; next?: boolean; half?: boolean } = {}): Promise<string> {
  const { frameAsWalnut } = await import('./send-frame.js');
  const { messageTitle } = await import('../peers/walnut-message-tag.js');
  // Whole as far as a paste goes: with no conversation above, this line is all the new session has of it.
  const quoted = cutQuote(words, 12_000, `walnut tools call open_items '{"words":"all"}' reads it whole`);
  const where = carried ? 'in the conversation above ' : '';
  return frameAsWalnut(`The user's ${opts.next ? 'message before this one' : 'last message'} ${where}${OWED_MARKS[opts.half ? 'half' : 'none']} (${owedWhy(opts)}): "${quoted}${OWED_ENDS[opts.next ? 'next' : 'alone']}`, 'engine-switch', undefined,
    // The words first on its card: the user looks there for the message this session still answers.
    messageTitle(`Still to answer: ${words}`));
}
