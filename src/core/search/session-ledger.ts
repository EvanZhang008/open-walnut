/**
 * The files a session touched over its WHOLE life, for search: "which session wrote X?"
 *
 * Why (2026-12-14): a session's search document holds only the end of its transcript (the
 * newest 4 MB read, then the newest 50 KB of indexed text; session-content-indexer.ts), so
 * what an older turn did leaves search for good. A session appended to a config file with
 * `cat >>` about 210 MB before the end of its 1.1 GB transcript; its document held only its
 * last few hours, so a search for the file's name never named it, and an alarm about the file
 * found no owner. About a quarter of the session documents had dropped earlier turns that way.
 *
 * The ledger is a session's file names (the basenames tools named, and the file-like words of
 * each Bash command before any heredoc), read from the transcript in bounded steps from a cursor:
 *
 *   host      readSessionLedger scans [cursor, cursor + STEP_BYTES) where the transcript lives
 *             (its own host, through viaJudgingHost) and answers only the names and the new
 *             cursor. A remote session is never scanned from the leader: read here, its
 *             transcript would cross the link (an older host that does not know the read).
 *   leader    advanceSessionLedger keeps the cursor and the names in the index's host meta
 *             (two keys: the small cursor, read by the catch-up walk, and the names), so a
 *             restart or a rebuild of the index keeps what was scanned.
 *   document  sessionToDoc puts the names in the doc's `names`: exact-identifier rows that only
 *             a query word equal to one finds (no prefix match, no row length, no embedding).
 *
 * Each sync of a session steps its ledger once; session-ledger-walk.ts walks every session whose
 * cursor is behind, one step at a time, so a session nobody touches again is still read once.
 */
import { writeWithoutWaiting, type SearchIndex } from '../../lib/hybrid-search/index.js';
import type { SessionRecord } from '../types.js';
import { viaJudgingHost } from '../sessions/host-history-reads.js';
import { readHostOf, thisHostKey } from '../sessions/session-row-owner.js';
import { log } from '../../logging/index.js';
import { PATH_INPUT_KEYS } from '../session-content-indexer.js';

/** Bytes one step reads at most; one window is WINDOW_BYTES. */
export const STEP_BYTES = 64 * 1024 * 1024;
let stepBytes = STEP_BYTES;
/** Tests: a smaller step (null: the default). */
export function _setLedgerStepBytesForTesting(n: number | null): void { stepBytes = n ?? STEP_BYTES; }
const WINDOW_BYTES = 1024 * 1024;
/** A step stops after this long, at the window it reached (under the 2 s a host read is called slow). */
const STEP_MS = 1_500;
/** Lines longer than this are passed over (a huge Write's content); their names are lost. */
const MAX_LINE_CHARS = 4 * 1024 * 1024;
/** Lines longer than this are not parsed whole on the loop: their path inputs are read off the text. */
const PARSE_MAX_CHARS = 1024 * 1024;
/** How much of a Bash command (before its heredoc) is read for names. */
const COMMAND_HEAD_CHARS = 2_000;
/** Names a session keeps at most (the largest real one, 1.1 GB, had 6,633: 148 KB, read in 3.5 s). */
export const MAX_NAMES = 8_000;

/**
 * The extensions a bare word of a Bash command (one with no `/`) must end in to count as a file:
 * without them `os.path`, `console.log` and `json.dumps` read as files. A word with a `/` is a path.
 */
const FILE_EXTENSIONS = new Set([
  'md', 'mdx', 'txt', 'log', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'plist', 'xml', 'csv', 'tsv',
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'sh', 'bash', 'zsh', 'go', 'rs', 'rb', 'java', 'kt', 'swift', 'm', 'mm',
  'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'php', 'lua', 'sql', 'sqlite', 'db', 'html', 'htm', 'css', 'scss', 'svg', 'png',
  'jpg', 'jpeg', 'gif', 'webp', 'mp4', 'mov', 'webm', 'mp3', 'wav', 'pdf', 'docx', 'xlsx', 'pptx', 'zip', 'tar', 'gz',
  'tgz', 'lock', 'patch', 'diff', 'env', 'pem', 'pub', 'tf', 'hcl', 'proto', 'graphql', 'vue', 'svelte', 'ipynb', 'bak',
])
/** A file name: a stem (a dotfile's too), then an extension holding a letter. `src`, `1.5` and `e.g.` are none. */
const FILE_NAME_RE = /^\.?[a-z0-9_@+-][a-z0-9_.@+-]*\.(?=[a-z0-9]*[a-z])[a-z0-9]{1,10}$/;
/** A dotfile with no extension (`.zshrc`, `.gitignore`), and the dot folders that look like one. */
const DOTFILE_RE = /^\.[a-z][a-z0-9_-]{1,30}$/;
const DOT_FOLDERS = new Set(['.claude', '.git', '.github', '.config', '.local', '.cache', '.ssh', '.aws', '.vscode', '.idea', '.npm', '.bun', '.cargo', '.husky', '.venv', '.open-walnut'])
/** Code a command line holds that reads as a file with a known extension (`console.log`, `os.env`). */
const CODE_STEMS = new Set(['console', 'process', 'os', 'sys', 'json', 'math', 'path', 'logger', 'log', 'window', 'document', 'self', 'this', 'util', 'np', 'pd', 'req', 'res'])

/** What splits a command line into words: blanks, shell operators and quotes. */
const COMMAND_SPLIT_RE = /[\s;|&<>()'"`=,{}[\]$]+/;

/** The file name a path ends in, lowercased, or null when it names no file. */
export function fileNameOf(p: string): string | null {
  // `file.ts:42` and `file.ts:42:7` name the file.
  const base = p.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop()?.toLowerCase().replace(/(?::\d+){1,2}$/, '') ?? '';
  if (base.length < 3 || base.length > 120) return null;
  return FILE_NAME_RE.test(base) || (DOTFILE_RE.test(base) && !DOT_FOLDERS.has(base)) ? base : null;
}

/** The file names one tool call names: its path input, and the file-like words of a Bash command's first line. */
export function fileNamesOfTool(name: string | undefined, input: unknown): string[] {
  if (!input || typeof input !== 'object') return [];
  const rec = input as Record<string, unknown>;
  const out: string[] = [];
  for (const key of PATH_INPUT_KEYS) {
    const v = rec[key];
    if (typeof v === 'string' && v) { const n = fileNameOf(v); if (n) out.push(n); break; }
  }
  if (name === 'Bash' && typeof rec.command === 'string') {
    for (const word of commandHead(rec.command).split(COMMAND_SPLIT_RE)) {
      // A URL or a git range (`origin/main..HEAD`) names no file.
      if (!word || word.includes('://') || word.includes('..')) continue;
      const n = fileNameOf(word);
      if (!n) continue;
      const dot = n.lastIndexOf('.');
      // A dotfile, or a known extension on a stem that is no code (`console.log`).
      if (n.startsWith('.') || (FILE_EXTENSIONS.has(n.slice(dot + 1)) && !CODE_STEMS.has(n.slice(0, dot)))) out.push(n);
    }
  }
  return out;
}

/**
 * A command's lines up to the one that opens a heredoc (that line included: `cat <<'EOF' >> x.yaml`
 * names its file after the marker): the heredoc's body is the file's text, not the files it touched.
 */
function commandHead(command: string): string {
  const lines: string[] = [];
  let chars = 0;
  for (const line of command.split('\n')) {
    lines.push(line);
    chars += line.length + 1;
    if (line.includes('<<') || chars >= COMMAND_HEAD_CHARS) break;
  }
  return lines.join('\n').slice(0, COMMAND_HEAD_CHARS);
}

/** The file names of the tool calls in transcript lines (the CLI's JSONL: assistant lines hold tool_use blocks). */
export function fileNamesOfLines(lines: readonly string[], into: Set<string>): void {
  for (const line of lines) {
    if (!line.includes('"tool_use"') || line.length > MAX_LINE_CHARS) continue;
    if (line.length > PARSE_MAX_CHARS) { pathInputsOfText(line, into); continue; }
    let row: { type?: string; message?: { content?: unknown } };
    try { row = JSON.parse(line); } catch { continue; }
    // Not the CLI's request copies (api-request-blob lines repeat earlier calls) nor a user line.
    if (row?.type !== 'assistant' || !Array.isArray(row.message?.content)) continue;
    for (const block of row.message.content as Array<{ type?: string; name?: string; input?: unknown }>) {
      if (block?.type !== 'tool_use') continue;
      for (const n of fileNamesOfTool(block.name, block.input)) into.add(n);
    }
  }
}

/** A path input's value as the JSON line spells it (a long line is not parsed whole; see PARSE_MAX_CHARS). */
const PATH_INPUT_TEXT_RE = /"(?:file_path|notebook_path|path)":"((?:[^"\\]|\\.){1,1000})"/g;

/** The file names of the path inputs in a line too long to parse on the loop (an assistant line only). */
function pathInputsOfText(line: string, into: Set<string>): void {
  if (!line.includes('"type":"assistant"')) return;
  for (const m of line.matchAll(PATH_INPUT_TEXT_RE)) {
    let v: string;
    try { v = JSON.parse(`"${m[1]}"`); } catch { continue; }
    const n = fileNameOf(v);
    if (n) into.add(n);
  }
}

/** Where a scan starts: the file incarnation it read (null: unknown) and the byte it reached. */
export interface LedgerCursor { epoch: string | null; at: number }
/** One step's answer: the cursor it reached, the file's size, and the names it read. */
export interface LedgerStep extends LedgerCursor { size: number; names: string[] }
/** The host looked where the transcript would be and found none. */
export interface LedgerMissing { missing: true }

/**
 * One step of the session's ledger, scanned where its transcript is. `missing`: its host looked and
 * found no transcript. Null: not read now (a remote session whose host does not answer this read, an
 * older host or one away): no verdict on the transcript.
 */
export function readSessionLedger(row: SessionRecord, from: LedgerCursor | null): Promise<LedgerStep | LedgerMissing | null> {
  return viaJudgingHost(row.claudeSessionId, row.host, 'readSessionLedger', [from], () => readSessionLedgerHere(row, from));
}

async function readSessionLedgerHere(row: SessionRecord, from: LedgerCursor | null): Promise<LedgerStep | LedgerMissing | null> {
  // A remote session read here would move its whole transcript over the link: only its host scans it.
  if (readHostOf(row) && !thisHostKey()) return null;
  const { locateSessionTranscript } = await import('../session-history.js');
  const loc = await locateSessionTranscript(row.claudeSessionId, row.cwd, row.host);
  if (!loc) return { missing: true };
  const epoch = loc.epoch ?? null;
  // Another file under the same name (a rewrite), or one shorter than the cursor: from its start.
  const start = from && from.epoch === epoch && from.at <= loc.size ? from.at : 0;
  const names = new Set<string>();
  const at = await scanLines(loc.reader, loc.path, start, Math.min(loc.size, start + stepBytes), (lines) => fileNamesOfLines(lines, names));
  return { epoch, at, size: loc.size, names: [...names] };
}

/**
 * Hand the whole lines of [start, end) of a file to `take`, a window at a time, and answer the
 * byte after the last whole line read: the cursor is always a line's start, so a line still being
 * written at the end is read by the next step. `start` is a line's start (0, or a cursor this
 * answered). A line over MAX_LINE_CHARS is passed over to its newline, unread. Stops early after
 * STEP_MS, or where the file can no longer be read.
 */
export async function scanLines(
  reader: { readRangeBytes(path: string, start: number, length: number): Promise<{ buf: Buffer; fileSize: number; eof: boolean } | null> },
  filePath: string,
  start: number,
  end: number,
  take: (lines: string[]) => void,
): Promise<number> {
  const began = Date.now();
  let at = start;
  /** The bytes of a line begun in an earlier window (null: passing over an oversized one). */
  let carry: Buffer[] | null = [];
  let carried = 0;
  let pos = start;
  // A step ends on time only once it read a line: a slow disk still moves every step on.
  while (pos < end && (at === start || Date.now() - began < STEP_MS)) {
    const got = await reader.readRangeBytes(filePath, pos, Math.min(WINDOW_BYTES, end - pos)).catch(() => null);
    if (!got || got.buf.length === 0) break;
    const buf = got.buf;
    pos += buf.length;
    const lines: string[] = [];
    let from = 0;
    for (let nl = buf.indexOf(10); nl !== -1; nl = buf.indexOf(10, from)) {
      if (carry === null) { carry = []; carried = 0; } // the oversized line ends here, unread
      else if (carried > 0) { carry.push(buf.subarray(from, nl)); lines.push(Buffer.concat(carry).toString('utf-8')); carry = []; carried = 0; }
      else lines.push(buf.toString('utf-8', from, nl));
      from = nl + 1;
      at = pos - buf.length + from;
    }
    if (from < buf.length && carry !== null) {
      carried += buf.length - from;
      if (carried > MAX_LINE_CHARS) carry = null;
      else carry.push(Buffer.from(buf.subarray(from)));
    }
    if (lines.length) take(lines);
    if (got.eof) break;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  // One line longer than the whole step (no newline in it): passed over, or no step would end it.
  // The next step starts inside it, and its rest parses as no line.
  if (at === start && pos >= end && carry === null) return pos;
  return at;
}

// ── The leader's record ─────────────────────────────────────────────────────

const AT_KEY = (sid: string) => `session-ledger-at:${sid}`;
const NAMES_KEY = (sid: string) => `session-ledger:${sid}`;
/** A session whose transcript could not be read is asked again after this long (by the walk). */
export const MISS_RETRY_MS = 24 * 60 * 60_000;

/**
 * The kept cursor: where the scan reached, the file's size then, when a step last found no
 * transcript, and `pending`: names were found that the session's document does not hold yet (its
 * resync was asked for; a restart before it ran asks again).
 */
export interface KeptCursor extends LedgerCursor { size: number; missingAt?: number; pending?: true }

/** The cursor kept for a session (null: never scanned). */
export function ledgerCursorOf(index: SearchIndex, sid: string): KeptCursor | null {
  const raw = index.readHostMeta(AT_KEY(sid));
  if (!raw) return null;
  try {
    // `missAt` (the first release) is not read: it also marked sessions whose host did not answer yet.
    const v = JSON.parse(raw) as { epoch?: unknown; at?: unknown; size?: unknown; missingAt?: unknown; pending?: unknown };
    if (typeof v.at !== 'number' || typeof v.size !== 'number') return null;
    return {
      epoch: typeof v.epoch === 'string' ? v.epoch : null, at: v.at, size: v.size,
      ...(typeof v.missingAt === 'number' ? { missingAt: v.missingAt } : {}), ...(v.pending === true ? { pending: true as const } : {}),
    };
  } catch {
    return null;
  }
}

/** The file names kept for a session. */
export function ledgerNamesOf(index: SearchIndex, sid: string): string[] {
  const raw = index.readHostMeta(NAMES_KEY(sid));
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string') : [];
  } catch {
    return [];
  }
}

/** One kept step: the names it added, the whole kept list, and where the cursor stands. */
export interface LedgerAdvance {
  added: string[];
  names: string[];
  /** The cursor has not reached the file's end. */
  behind: boolean;
  /** The step read further (or read a replaced file from its start). */
  moved: boolean;
}

/**
 * One step of a session's ledger, kept. Null: the step could not run (no transcript where it was
 * looked for, a host that does not answer the read, the index busy): what was kept stays, and a
 * transcript its host found missing is marked (missingAt) so the walk asks again only after MISS_RETRY_MS.
 */
export async function advanceSessionLedger(index: SearchIndex, session: Pick<SessionRecord, 'claudeSessionId' | 'host' | 'cwd'>): Promise<LedgerAdvance | null> {
  const sid = session.claudeSessionId;
  // One step of a session at a time (a sync and the walk): two from the same cursor read it twice.
  if (!sid || stepping.has(sid)) return null;
  stepping.add(sid);
  try {
    return await advanceOnce(index, sid, session);
  } finally {
    stepping.delete(sid);
  }
}

const stepping = new Set<string>();

async function advanceOnce(index: SearchIndex, sid: string, session: Pick<SessionRecord, 'claudeSessionId' | 'host' | 'cwd'>): Promise<LedgerAdvance | null> {
  const kept = ledgerCursorOf(index, sid);
  let step: LedgerStep | LedgerMissing | null;
  try {
    step = await readSessionLedger(session as SessionRecord, kept && { epoch: kept.epoch, at: kept.at });
  } catch (err) {
    log.memory.debug('search: session ledger step failed', { sessionId: sid, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
  if (step && 'missing' in step) {
    const { epoch, at, size } = kept ?? { epoch: null, at: 0, size: 0 };
    keep(index, () => index.writeHostMeta(AT_KEY(sid), JSON.stringify({ epoch, at, size, missingAt: Date.now() })));
    return null;
  }
  if (!step || typeof step.at !== 'number' || typeof step.size !== 'number' || !Array.isArray(step.names)) return null;
  const names = ledgerNamesOf(index, sid);
  const have = new Set(names);
  const added: string[] = [];
  for (const n of step.names) {
    if (typeof n !== 'string' || have.has(n) || names.length >= MAX_NAMES) continue;
    have.add(n); names.push(n); added.push(n);
  }
  const moved = !kept || kept.epoch !== step.epoch || kept.at !== step.at;
  const changed = moved || kept.size !== step.size || kept.missingAt !== undefined;
  const ok = keep(index, () => {
    if (added.length) index.writeHostMeta(NAMES_KEY(sid), JSON.stringify(names));
    if (changed) index.writeHostMeta(AT_KEY(sid), JSON.stringify({ epoch: step.epoch, at: step.at, size: step.size, ...(kept?.pending ? { pending: true } : {}) }));
  });
  // Not kept (the index busy): as if the step had not run; the next one reads the same bytes.
  if (!ok) return null;
  return { added, names, behind: step.at < step.size, moved };
}

/**
 * Write the ledger's keys in one transaction that never waits for another connection's lock (the
 * passage worker's vector pass writes the same file; a wait holds the loop up to the busy timeout).
 * False: busy, nothing written.
 */
function keep(index: SearchIndex, write: () => void): boolean {
  try {
    writeWithoutWaiting(index.db, () => index.db.transaction(write)());
    return true;
  } catch {
    return false;
  }
}

/** Mark (true) or clear (false) that the session's document lacks names the ledger holds (KeptCursor.pending). */
export function markLedgerPending(index: SearchIndex, sid: string, pending: boolean): void {
  const kept = ledgerCursorOf(index, sid);
  if (!kept || (kept.pending === true) === pending) return;
  const { pending: _was, ...rest } = kept;
  keep(index, () => index.writeHostMeta(AT_KEY(sid), JSON.stringify(pending ? { ...rest, pending: true } : rest)));
}

/** Forget a session's ledger (deleted, or never to be indexed). */
export function dropSessionLedger(index: SearchIndex, sid: string): void {
  keep(index, () => {
    index.writeHostMeta(AT_KEY(sid), null);
    index.writeHostMeta(NAMES_KEY(sid), null);
  });
}
