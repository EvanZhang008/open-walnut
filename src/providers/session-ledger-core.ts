/**
 * The file names of a session's transcript, read in bounded steps from a cursor: the part of the
 * search ledger (src/core/search/session-ledger.ts) that runs where the transcript is: the process
 * manager of the machine holding it answers `ledger.scan` with it (daemon-changes.ts, 'ledger-v1'),
 * for every session, the leader's own included. Only the names and the cursor cross the link, never
 * the transcript, and an archived session is never restored for it (it answers missing).
 *
 * Node built-ins only: the process manager's bundle carries it (scripts/build-daemon.sh).
 */
import fsp from 'node:fs/promises'
import { sameStreamEpoch, streamEpochOf } from './stream-epoch-core.js';

/** Tool-input keys that carry a file path across the built-in tool set
 *  (Read/Edit/Write/NotebookEdit use file_path; Glob/Grep use path). */
export const PATH_INPUT_KEYS = ['file_path', 'path', 'notebook_path'] as const

/** Bytes one step reads at most; one window is WINDOW_BYTES. */
export const STEP_BYTES = 64 * 1024 * 1024;
/** The smallest step a host takes when asked for one (a smaller ask is a test's). */
export const MIN_STEP_BYTES = 64 * 1024;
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
// Names only, matched against a word: never a place this code reads or writes.
const DOT_FOLDERS = new Set('.claude .git .github .config .local .cache .ssh .aws .vscode .idea .npm .bun .cargo .husky .venv .open-walnut'.split(' '))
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

/** What a step reads with: a range of a file's bytes (the leader's file reader, or an open file). */
export interface LedgerReader { readRangeBytes(path: string, start: number, length: number): Promise<{ buf: Buffer; fileSize: number; eof: boolean } | null> }

/**
 * One step from `from`: another file under the same name (another epoch), or one shorter than the
 * cursor, is read from its start.
 */
export async function ledgerStep(reader: LedgerReader, filePath: string, size: number, epoch: string | null, from: LedgerCursor | null, stepBytes: number): Promise<LedgerStep> {
  const start = from && sameStreamEpoch(from.epoch, epoch) && from.at <= size ? from.at : 0;
  const names = new Set<string>();
  const at = await scanLines(reader, filePath, start, Math.min(size, start + stepBytes), (lines) => fileNamesOfLines(lines, names));
  return { epoch, at, size, names: [...names].slice(0, MAX_NAMES) };
}

/** One step of a transcript on this host's disk (null: it could not be opened). */
export async function ledgerStepOfFile(filePath: string, from: LedgerCursor | null, stepBytes: number): Promise<LedgerStep | null> {
  let fh: Awaited<ReturnType<typeof fsp.open>>;
  try { fh = await fsp.open(filePath, 'r'); } catch { return null; }
  try {
    const st = await fh.stat();
    // One window buffer for the step: scanLines copies what it keeps of a window before the next read.
    const window = Buffer.allocUnsafe(WINDOW_BYTES);
    const reader: LedgerReader = {
      async readRangeBytes(_p, start, length) {
        const { bytesRead } = await fh.read(window, 0, Math.min(length, WINDOW_BYTES), start);
        return { buf: window.subarray(0, bytesRead), fileSize: st.size, eof: start + bytesRead >= st.size };
      },
    };
    // The file's incarnation as the process manager names it everywhere (session-changes-core.ts).
    return await ledgerStep(reader, filePath, st.size, streamEpochOf(st), from, stepBytes);
  } finally {
    await fh.close().catch(() => {});
  }
}

/** The cursor a `ledger.scan` frame carries (null: none, or not one). */
export function ledgerCursorArg(v: unknown): LedgerCursor | null {
  if (!v || typeof v !== 'object') return null;
  const c = v as { epoch?: unknown; at?: unknown };
  if (typeof c.at !== 'number' || !Number.isSafeInteger(c.at) || c.at < 0) return null;
  return { epoch: typeof c.epoch === 'string' ? c.epoch : null, at: c.at };
}
