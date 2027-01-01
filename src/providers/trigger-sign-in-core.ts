/**
 * A sign-in the checks of a host read through, known to Walnut itself (2026-12-21: after the
 * unreadable contract shipped, a dozen checks still answered a bare `{"fire": false}` while a dev
 * host's sign-in was out; one Slack watch alone said "no change" 257 times in five hours, because
 * nothing it printed said why. A fix that waits on every script to say so never covers the class.)
 *
 * The user names each sign-in once (config `trigger_sign_ins`): a command that says whether it is
 * signed in (exit 0 signed in, exit 1 signed out; anything else, a timeout too, is unknown and
 * changes nothing) and the words a check that reads through it uses (a tool's name, a cookie
 * file's path). The server sends the sign-ins of a host with each def (TriggerDef.signIns); the
 * host's Walnut server then reads every quiet or failed run of a check whose run line or script
 * files name one of those words while that sign-in is out as "could not read: <name> is signed
 * out", whatever the script printed. Its state is the cursor kept and the run never counted
 * toward the stop, as any unreadable run (trigger-unreadable-core.ts).
 *
 * The probe runs at most once per SIGN_IN_FRESH_MS per command, and only when a check that uses it
 * ran without firing. Script files are read async, at most SCRIPT_FILES_MAX of them, each up to
 * SCRIPT_READ_MAX, cached by mtime and size. Validation and matching are pure; the I/O is handed in.
 */

import { posix } from 'node:path';

/** One sign-in as the server sends it with a def. */
export interface TriggerSignIn {
  /** What the user calls it ("the work sign-in"): the reason a run reports names it. */
  name: string;
  /** A shell line: exit 0 signed in, exit 1 signed out, anything else unknown. */
  check: string;
  /** Words a check that reads through it names (any case): a tool, a path, a host name. */
  uses: string[];
}

export const SIGN_INS_MAX = 8;
export const SIGN_IN_NAME_MAX = 80;
export const SIGN_IN_CHECK_MAX = 2_000;
export const SIGN_IN_USES_MAX = 32;
export const SIGN_IN_WORD_MIN = 3;
export const SIGN_IN_WORD_MAX = 120;
/** The most text of one def's sign-ins (names, checks and words). */
export const SIGN_INS_BYTES_MAX = 8 * 1024;
/** How long one probe's answer stands. */
export const SIGN_IN_FRESH_MS = 2 * 60_000;
/** A probe's deadline: past it the sign-in is unknown. */
export const SIGN_IN_PROBE_TIMEOUT_S = 20;
/** The most script files of one check read for its words (the run line's, then theirs). */
export const SCRIPT_FILES_MAX = 8;
/** The most paths of one check looked for: a script may name many that are no file (a URL's path). */
const PATHS_LOOKED_MAX = 64;
/** The most of one script file read. */
export const SCRIPT_READ_MAX = 512 * 1024;
/** The most script files the watch keeps read. */
const FILES_KEPT_MAX = 256;

/** The sign-ins of a pushed def the host keeps: a malformed entry is dropped, never the def. */
export function validateSignIns(raw: unknown): TriggerSignIn[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: TriggerSignIn[] = [];
  let bytes = 0;
  for (const s of raw.slice(0, SIGN_INS_MAX)) {
    if (!s || typeof s !== 'object') continue;
    const r = s as Record<string, unknown>;
    const name = typeof r.name === 'string' ? r.name.trim().slice(0, SIGN_IN_NAME_MAX) : '';
    const check = typeof r.check === 'string' ? r.check.trim() : '';
    const uses = Array.isArray(r.uses)
      ? [...new Set(r.uses.filter((w): w is string => typeof w === 'string').map((w) => w.trim())
        .filter((w) => w.length >= SIGN_IN_WORD_MIN && w.length <= SIGN_IN_WORD_MAX))].slice(0, SIGN_IN_USES_MAX)
      : [];
    if (!name || !check || check.length > SIGN_IN_CHECK_MAX || !uses.length) continue;
    // Every def carries its host's sign-ins: past SIGN_INS_BYTES_MAX the rest are dropped, so 130 defs stay small.
    bytes += name.length + check.length + uses.join('').length;
    if (bytes > SIGN_INS_BYTES_MAX) break;
    out.push({ name, check, uses });
  }
  return out.length ? out : undefined;
}

/** What the hash of a set adds for a def's sign-ins (empty for none, so a set without them keeps its hash). */
export function signInsKey(signIns: readonly TriggerSignIn[] | undefined): string[] {
  return signIns?.length ? ['signIns', JSON.stringify(signIns.map((s) => [s.name, s.check, s.uses]))] : [];
}

/** The probe's exit, read: 0 signed in, 1 signed out, anything else (a timeout, a signal) unknown. */
export function signInStateOf(proc: { exitCode: number | null; timedOut?: boolean }): 'in' | 'out' | 'unknown' {
  if (proc.timedOut) return 'unknown';
  return proc.exitCode === 0 ? 'in' : proc.exitCode === 1 ? 'out' : 'unknown';
}

/** In every such reason: a sign-in is what is out, not the check. */
export const SIGNED_OUT_WORDS = 'is signed out on this host';

/** The reason a run of a check that reads through a signed-out sign-in reports. */
export function signedOutReason(name: string, failed?: string): string {
  return `${name} ${SIGNED_OUT_WORDS}, so this check read nothing${failed ? ` (its run failed: ${failed})` : ''}`;
}

const SCRIPT_EXT = /\.(?:sh|bash|zsh|py|js|mjs|cjs|ts|rb|pl)$/i;
// A path in a shell line or a script: ~/..., $HOME/..., /abs/..., ./rel or ../rel.
const PATH_RE = /(?:^|[\s'"=;|&(`:,[])((?:~|\$HOME|\$\{HOME\})?\/[^\s'"`;|&()<>,\]]+|\.\.?\/[^\s'"`;|&()<>,\]]+)/g;
// A script beside the one that names it: a path after an expansion ($(dirname "$0")/x.py, "$HERE/x.py", ${0%/*}/x.py,
// f"{HERE}/x.py"), a ./x.py after a cd to its folder, or a name joined to its folder (join(HERE, "x.py"), HERE / "x.py").
const BESIDE_RES = [
  /(?:\)|(?<!\$\{HOME)\}|\$(?!HOME\b)[A-Za-z_]\w*)["']?\/((?:[\w.-]+\/)*[\w.-]+)/g,
  /(?:^|[\s'"=;|&(])\.\/((?:[\w.-]+\/)*[\w.-]+)/g,
  /(?:\bjoin\([^\n]{0,200}?,|[\w)] ?\/) ?['"]([\w-][\w.-]*)['"]/g,
];

/**
 * The files a text names that may be scripts, as absolute paths: a name with a script's extension,
 * or one with no extension at all (read as a script only when it starts with `#!`). `dir`: the folder
 * of the script the text is, for the ones it names beside itself (2026-12-24: a `check.sh` that only
 * runs `$(dirname "$0")/check.py` hid what the check reads through). Pure.
 */
export function scriptPathsOf(text: string, ctx: { home: string; cwd: string; dir?: string }): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(PATH_RE)) {
    let p = m[1]!;
    const base = p.slice(p.lastIndexOf('/') + 1);
    if (!base || (!SCRIPT_EXT.test(p) && base.includes('.'))) continue;
    if (p.startsWith('~/')) p = `${ctx.home}${p.slice(1)}`;
    else if (p.startsWith('$HOME/')) p = `${ctx.home}${p.slice(5)}`;
    else if (p.startsWith('${HOME}/')) p = `${ctx.home}${p.slice(7)}`;
    else if (p.startsWith('./') || p.startsWith('../')) p = `${ctx.cwd.replace(/\/$/, '')}/${p}`;
    else if (!p.startsWith('/')) continue;
    out.add(p);
  }
  if (ctx.dir !== undefined) {
    for (const re of BESIDE_RES) {
      for (const m of text.matchAll(re)) if (SCRIPT_EXT.test(m[1]!)) out.add(posix.join(ctx.dir, m[1]!));
    }
  }
  return [...out];
}

const WORDS = new Map<string, RegExp>();
/**
 * A word of `uses` as it matches: one made of letters, digits, `-` and `_` only ("sso", "slack-mcp")
 * matches as a whole word ("sso" is not in "process"); one with a `/` or `.` (a path) anywhere.
 */
function wordRe(word: string): RegExp {
  let re = WORDS.get(word);
  if (!re) {
    const esc = word.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    re = /^[a-z0-9_-]+$/i.test(word) ? new RegExp(`(?<![a-z0-9_-])${esc}(?![a-z0-9_-])`) : new RegExp(esc);
    if (WORDS.size > 1_000) WORDS.clear();
    WORDS.set(word, re);
  }
  return re;
}

/** Whether a text names one of a sign-in's words (any case). Pure. */
export function namesSignIn(text: string, signIn: Pick<TriggerSignIn, 'uses'>): boolean {
  return namesLower(text.toLowerCase(), signIn);
}

function namesLower(lower: string, signIn: Pick<TriggerSignIn, 'uses'>): boolean {
  return signIn.uses.some((w) => wordRe(w).test(lower));
}

export interface SignInWatchIo {
  /** Run a probe off the loop, for the Walnut `home` names: its exit code, and whether its deadline ended it. */
  probe(check: string, home: string): Promise<{ exitCode: number | null; timedOut?: boolean }>;
  /** A file's mtime and size, or null for none (or not a regular file). */
  stat(path: string): Promise<{ mtimeMs: number; size: number } | null>;
  /** Up to `max` bytes of a file as text, or null. */
  read(path: string, max: number): Promise<string | null>;
  nowMs(): number;
  home: string;
}

/** One file as read: its text in lower case and the files it names, or nothing for a file that is no script. */
interface ReadFile { mtimeMs: number; size: number; lower: string; paths: string[] }

/**
 * The host's watch of its sign-ins: `signedOut(def)` is the first of the def's sign-ins its check
 * reads through and that is signed out now, or undefined (none, signed in, or unknown).
 */
export function createSignInWatch(io: SignInWatchIo) {
  const probes = new Map<string, { state: 'in' | 'out' | 'unknown'; atMs: number }>();
  const inFlight = new Map<string, Promise<'in' | 'out' | 'unknown'>>();
  // Least recently used first (a hit moves to the end), at most FILES_KEPT_MAX.
  const files = new Map<string, ReadFile>();

  async function stateOf(check: string, home: string): Promise<'in' | 'out' | 'unknown'> {
    // Each Walnut's own answer: whether this machine's guards read the probe is its person's switch.
    const key = `${home}\n${check}`;
    const kept = probes.get(key);
    if (kept && io.nowMs() - kept.atMs < SIGN_IN_FRESH_MS) return kept.state;
    const running = inFlight.get(key);
    if (running) return running;
    const p = io.probe(check, home).then(signInStateOf, () => 'unknown' as const).then((state) => {
      probes.set(key, { state, atMs: io.nowMs() });
      return state;
    }).finally(() => inFlight.delete(key));
    inFlight.set(key, p);
    return p;
  }

  async function fileOf(path: string, ctx: { home: string; cwd: string }): Promise<ReadFile | null> {
    const st = await io.stat(path).catch(() => null);
    if (!st) { files.delete(path); return null; }
    const kept = files.get(path);
    if (kept && kept.mtimeMs === st.mtimeMs && kept.size === st.size) {
      files.delete(path); files.set(path, kept);
      return kept;
    }
    const text = await io.read(path, SCRIPT_READ_MAX).catch(() => null);
    if (text === null) return null;
    // A name with no extension is a script only with a `#!` line (else a binary or data: nothing kept).
    const script = SCRIPT_EXT.test(path) || text.startsWith('#!');
    const entry: ReadFile = script
      ? { mtimeMs: st.mtimeMs, size: st.size, lower: text.toLowerCase(), paths: scriptPathsOf(text, { ...ctx, dir: posix.dirname(path) }) }
      : { mtimeMs: st.mtimeMs, size: st.size, lower: '', paths: [] };
    files.delete(path);
    files.set(path, entry);
    while (files.size > FILES_KEPT_MAX) files.delete(files.keys().next().value!);
    return entry;
  }

  /** The run line and the script files it names, then the ones those name (three levels: a wrapper, its check, the check's reader; SCRIPT_FILES_MAX), in lower case. */
  async function textsOf(check: { run: string; cwd?: string }): Promise<string[]> {
    const ctx = { home: io.home, cwd: check.cwd || io.home };
    const texts = [check.run.toLowerCase()];
    const seen = new Set<string>();
    let read = 0;
    let next = scriptPathsOf(check.run, ctx);
    for (let depth = 0; depth < 3 && next.length; depth++) {
      const found: string[] = [];
      for (const p of next) {
        if (seen.has(p) || read >= SCRIPT_FILES_MAX || seen.size >= PATHS_LOOKED_MAX) continue;
        seen.add(p);
        const file = await fileOf(p, ctx);
        if (!file) continue;
        read++;
        if (!file.lower) continue;
        texts.push(file.lower);
        found.push(...file.paths);
      }
      next = found;
    }
    return texts;
  }

  return {
    async signedOut(def: { check?: { run: string; cwd?: string }; signIns?: readonly TriggerSignIn[] }, home = ''): Promise<TriggerSignIn | undefined> {
      if (!def.check || !def.signIns?.length) return undefined;
      const texts = await textsOf(def.check);
      for (const s of def.signIns) {
        if (!texts.some((t) => namesLower(t, s))) continue;
        if (await stateOf(s.check, home) === 'out') return s;
      }
      return undefined;
    },
    /** Tests: forget every probe and file read. */
    forget(): void { probes.clear(); files.clear(); },
  };
}

export type SignInWatch = ReturnType<typeof createSignInWatch>;
