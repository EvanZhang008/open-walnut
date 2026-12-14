/**
 * Who had the CPU when the machine starved the server (stall-recorder.ts).
 *
 * A `starved` flight record says the machine did not run the loop thread; on
 * 2026-12-14 at 04:54Z it said so for four minutes at load 96 to 104 of 14
 * cores, and nothing said which processes took the CPU. By the time anyone
 * looked they were gone. So a starved record (or one written while load1 is
 * over the core count) carries `topCpu`: the top processes by CPU at that
 * moment, from `ps` started off the loop (src/lib/spawn-off-thread.ts). On
 * Linux ps's %CPU is the lifetime average, so the current CPU comes from the
 * second frame of `top` run beside it (`source: 'top'`), and ps's own figure
 * only when top is missing or fails (`source: 'ps'`). macOS ps's %CPU is a
 * recent average already.
 *
 * Rules: a sample starts only when such a record is on its way (nothing runs
 * otherwise), at most one every TOP_MIN_GAP_MS (records inside that gap share
 * it, and it says when it was taken: `at`), and each has a deadline of
 * TOP_DEADLINE_MS. It never rejects and never throws into the recorder.
 *
 * Privacy: a command is its executable's base name and, for an interpreter,
 * at most the base name of a script FILE (a known script extension) or a
 * `-m` module. Anything else, inline code, a flag's value, an argument, ends
 * the name at the interpreter alone. Safe by default: a word is kept only when
 * it is clearly a script file.
 */

import { execText } from './stall-recorder-system.js';

export const TOP_COUNT = 8;
export const TOP_MIN_GAP_MS = 10_000;
/** Under the gap so two samples never overlap; a loaded Mac took 5 s for a 60 ms ps (spawn-pool-worker.ts). */
export const TOP_DEADLINE_MS = 8_000;
/** A process over this CPU percent counts toward `busyCount` and `busyCpuPct`. */
export const BUSY_CPU_PCT = 5;

export interface TopProcess {
  /** CPU percent of one core (over 100 for several), over `source`'s interval. */
  cpu: number;
  rssMb: number;
  etime: string;
  pid: number;
  cmd: string;
  /** This server itself, a direct child of it, or a deeper descendant. */
  own?: 'self' | 'child' | 'descendant';
}

export interface TopSample {
  /** When the sample was taken (ISO). */
  at: string;
  /** How long it took, start to parsed. */
  ms: number;
  /** Where `cpu` came from: top's second frame (current, Linux) or ps (recent on macOS, lifetime on Linux). */
  source: 'top' | 'ps';
  top: TopProcess[];
  /** Processes over BUSY_CPU_PCT, and their summed CPU percent. */
  busyCount: number;
  busyCpuPct: number;
}

// ── Command names ───────────────────────────────────────────────────────────

/** ps rows: pcpu rss etime pid ppid args (args last, may hold spaces). */
const ROW = /^\s*([\d.,]+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(\d+)\s+(.*)$/;

/**
 * Interpreters whose script file names the work. Walnut's own executable is one: the compiled
 * runtime (`walnut`, `walnut-<os>-<arch>` in a service's dist-bin) runs the server's workers as
 * `<exe> <dir>/embed-worker.js`. 2026-12-14: the recorder named such a child only by its
 * executable, so which worker had the CPU was not said.
 */
const INTERPRETER = /^(?:node|nodejs|bun|deno|python[\d.]*|pypy[\d.]*|ruby|perl|php|osascript|sh|bash|zsh|dash|ksh|fish|lua|walnut(?:-(?:darwin|linux)-(?:arm64|x64)(?:-musl)?)?)$/;
const PYTHON = /^(?:python[\d.]*|pypy[\d.]*)$/;
/** Letters of a short-flag cluster that make the rest inline code (-c, -e, -E, -p, -r; fish's -C). */
const INLINE_LETTERS = /[ceEpr]/;
const INLINE_LONG = new Set(['--eval', '--print', '--command']);
/** Flags whose value is the next word: it is skipped, never read as the script. */
const VALUE_FLAGS = new Set(['-W', '-X', '-I', '-o', '-O', '--require', '--import', '--loader', '--experimental-loader', '--preload', '--rcfile', '--init-file', '--config', '-C']);
const SCRIPT_FILE = /^[\w.+@-]{1,64}\.(?:js|mjs|cjs|ts|mts|cts|tsx|jsx|py|rb|pl|php|sh|bash|zsh|fish|lua)$/;
const MODULE = /^[\w.]{1,64}$/;
/** Runner subcommands that come before the script (bun run x.ts, deno run x.ts). */
const RUNNER_WORDS = new Set(['run', 'x', 'exec']);
/** An executable's base name: these characters only, else it is not named. */
const EXE = /^[\w.+@:-]{1,64}$/;
/** A macOS bundle at the start: /<dirs>/<Name>.app/Contents/MacOS/<Name>, the same Name. */
const BUNDLE = /^((?:\/[^/ ]+(?: [^/ -][^/ ]*)*)*\/)([^/]+)\.app\/Contents\/MacOS\//;

const baseName = (p: string): string => p.replace(/\/+$/, '').split('/').pop() ?? '';

/**
 * The command name of one ps `args` field (see the head for what it may keep).
 * ps prints argv joined by spaces, so past the app-bundle shape a space cannot
 * be told from an argument break: any other executable is its first word.
 */
export function commandName(args: string): string {
  const text = args.trim();
  // A Linux kernel thread: its bracketed name, whole.
  if (/^\[[^\]]{1,62}\]$/.test(text)) return text;
  const bundle = BUNDLE.exec(text);
  if (bundle) {
    const name = bundle[2];
    const after = text.slice(bundle[0].length);
    // Only one absolute path: the executable inside is the bundle's own name.
    if (after.startsWith(name) && (after.length === name.length || after[name.length] === ' ') && /^[\w .()+@-]{1,64}$/.test(name)) {
      return name;
    }
  }
  const m = /^(\S+)(.*)$/.exec(text);
  if (!m) return '?';
  const exe = baseName(m[1]);
  if (!EXE.test(exe)) return '?';
  if (!INTERPRETER.test(exe)) return exe;
  return `${exe}${scriptOf(exe, m[2].trim().split(/\s+/).filter(Boolean))}`;
}

/** ' <script>', ' -m <module>', ' -<flag>' for inline code, or '' (the interpreter alone). */
function scriptOf(exe: string, words: string[]): string {
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w.startsWith('--')) {
      const flag = w.split('=')[0];
      if (INLINE_LONG.has(flag)) return ` ${flag}`;
      if (VALUE_FLAGS.has(flag) && !w.includes('=')) i++;
      continue;
    }
    if (w.startsWith('-') && w.length > 1) {
      if (PYTHON.test(exe) && w.startsWith('-m')) {
        const mod = w.length > 2 ? w.slice(2) : words[i + 1];
        return mod && MODULE.test(mod) ? ` -m ${mod}` : '';
      }
      const letters = /^[A-Za-z]*/.exec(w.slice(1))?.[0] ?? '';
      const inline = INLINE_LETTERS.exec(letters)?.[0] ?? (exe === 'fish' && letters.includes('C') ? 'C' : undefined);
      if (inline) return ` -${inline}`;
      if (VALUE_FLAGS.has(w)) i++;
      continue;
    }
    if (i === 0 && RUNNER_WORDS.has(w) && /^(?:bun|deno)$/.test(exe)) continue;
    const file = baseName(w.split(/[?#]/)[0]);
    return SCRIPT_FILE.test(file) ? ` ${file}` : '';
  }
  return '';
}

// ── Parsing ─────────────────────────────────────────────────────────────────

/**
 * Current %CPU by pid from `top -b -n 2` output: its LAST frame (the first one
 * is the lifetime average too). Columns are found by the header's names.
 */
export function parseTopFrame(text: string): Map<number, number> {
  const out = new Map<number, number>();
  const header = /(?:^|\n)[ \t]*PID[ \t]/g;
  let at = -1;
  for (let m = header.exec(text); m; m = header.exec(text)) at = m.index;
  if (at < 0) return out;
  const lines = text.slice(at).split('\n').filter((l) => l.trim() !== '');
  const head = lines[0].trim().split(/\s+/);
  const pidAt = head.indexOf('PID');
  const cpuAt = head.indexOf('%CPU');
  if (pidAt < 0 || cpuAt < 0) return out;
  for (const line of lines.slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f.length < head.length) continue;
    const pid = Number(f[pidAt]);
    const cpu = Number(f[cpuAt].replace(',', '.'));
    if (Number.isInteger(pid) && Number.isFinite(cpu)) out.set(pid, cpu);
  }
  return out;
}

/**
 * Parse `ps -Ao pcpu,rss,etime,pid,ppid,args -r` (macOS) or
 * `ps -eo pcpu,rss,etime,pid,ppid,args --sort=-pcpu` (Linux) output, with the
 * current CPU from top when given. Only the kept rows are named.
 */
export function parsePsTop(text: string, selfPid: number, currentCpu?: Map<number, number>, count = TOP_COUNT): Omit<TopSample, 'at' | 'ms'> {
  const useTop = !!currentCpu && currentCpu.size > 0;
  const rows: Array<{ cpu: number; rss: number; etime: string; pid: number; ppid: number; args: string }> = [];
  for (const line of text.split('\n')) {
    const m = ROW.exec(line);
    if (!m) continue; // the header, and anything ps printed that is not a row
    const pid = Number(m[4]);
    const cpu = useTop ? currentCpu!.get(pid) ?? 0 : Number(m[1].replace(',', '.'));
    if (!Number.isFinite(cpu)) continue;
    rows.push({ cpu, rss: Number(m[2]), etime: m[3], pid, ppid: Number(m[5]), args: m[6] });
  }
  rows.sort((a, b) => b.cpu - a.cpu);
  const parentOf = new Map(rows.map((r) => [r.pid, r.ppid]));
  const ownership = (pid: number): TopProcess['own'] => {
    if (pid === selfPid) return 'self';
    let p = parentOf.get(pid);
    if (p === selfPid) return 'child';
    for (let hops = 0; p !== undefined && p > 1 && hops < 64; hops++) {
      p = parentOf.get(p);
      if (p === selfPid) return 'descendant';
    }
    return undefined;
  };
  let busyCount = 0;
  let busyCpu = 0;
  for (const r of rows) if (r.cpu > BUSY_CPU_PCT) { busyCount += 1; busyCpu += r.cpu; }
  const top = rows.slice(0, count).map((r): TopProcess => {
    const p: TopProcess = { cpu: r.cpu, rssMb: Math.round(r.rss / 1024), etime: r.etime, pid: r.pid, cmd: commandName(r.args) };
    const own = ownership(r.pid);
    if (own) p.own = own;
    return p;
  });
  return { source: useTop ? 'top' : 'ps', top, busyCount, busyCpuPct: Math.round(busyCpu * 10) / 10 };
}

// ── Running ─────────────────────────────────────────────────────────────────

/** The ps call for this platform, or null where there is none. */
export function psCommand(platform: NodeJS.Platform = process.platform): { cmd: string; args: string[] } | null {
  if (platform === 'darwin') return { cmd: 'ps', args: ['-Ao', 'pcpu,rss,etime,pid,ppid,args', '-r'] };
  if (platform === 'linux') return { cmd: 'ps', args: ['-eo', 'pcpu,rss,etime,pid,ppid,args', '--sort=-pcpu'] };
  return null;
}

/** Linux: two frames half a second apart; the second is the CPU over that half second. */
export const LINUX_TOP = { cmd: 'top', args: ['-b', '-n', '2', '-d', '0.5', '-w', '512'] };

/** The raw outputs: ps's rows, and (Linux) top's frames when it ran. */
export interface TopRaw { ps: string | null; top?: string | null }
export type TopRunner = (deadlineMs: number) => Promise<TopRaw | null>;

/** ps prints every process of the machine: kilobytes a row with a browser's flags, before COLUMNS cuts them. */
const MAX_OUTPUT = 8 << 20;

/** ps (and top on Linux) at once, started off the loop, each with its own timeout. */
const runChildren: TopRunner = async (deadlineMs) => {
  const ps = psCommand();
  if (!ps) return null;
  // COLUMNS bounds the args column (both ps honour it): the command name needs only its start, and
  // an unbounded line of a browser's flags is kilobytes a process. LC_ALL=C keeps the '.'. top
  // gets no HOME, so a user's toprc cannot change its columns.
  const env = { ...process.env, COLUMNS: '512', LC_ALL: 'C' };
  const [psText, topText] = await Promise.all([
    execText(ps.cmd, ps.args, deadlineMs, { env, maxBuffer: MAX_OUTPUT }),
    process.platform === 'linux'
      ? execText(LINUX_TOP.cmd, LINUX_TOP.args, deadlineMs, { env: { ...env, HOME: '/nonexistent', XDG_CONFIG_HOME: '/nonexistent' }, maxBuffer: MAX_OUTPUT })
      : Promise.resolve(null),
  ]);
  return { ps: psText, top: topText };
};

/** A sample on its way or taken: `done` and `value` are set when it settles. */
export interface TopPending {
  promise: Promise<TopSample | null>;
  done: boolean;
  value: TopSample | null;
}

let run: TopRunner = runChildren;
let deadlineMs = TOP_DEADLINE_MS;
let last: { startedMono: number; pending: TopPending } | null = null;

/**
 * The top processes now, or the sample taken under TOP_MIN_GAP_MS ago (or still
 * on its way). Resolves null on a failure or past the deadline; never rejects.
 * `monoNow` is a monotonic clock (performance.now()), so a wall clock step cannot hold the gap.
 */
export function takeTopSample(monoNow = performance.now()): TopPending {
  if (last && monoNow - last.startedMono < TOP_MIN_GAP_MS) return last.pending;
  const at = new Date().toISOString();
  const t0 = performance.now();
  const pending: TopPending = { promise: Promise.resolve(null), done: false, value: null };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((r) => { timer = setTimeout(() => r(null), deadlineMs); timer.unref?.(); });
  let started: Promise<TopRaw | null>;
  try { started = run(deadlineMs); } catch { started = Promise.resolve(null); }
  pending.promise = Promise.race([started.catch(() => null), deadline])
    .then((raw) => {
      if (!raw?.ps) return null;
      const parsed = parsePsTop(raw.ps, process.pid, raw.top ? parseTopFrame(raw.top) : undefined);
      if (parsed.top.length === 0) return null;
      return { at, ms: Math.round(performance.now() - t0), ...parsed };
    })
    .catch(() => null)
    .then((v) => { if (timer) clearTimeout(timer); pending.done = true; pending.value = v; return v; });
  last = { startedMono: monoNow, pending };
  return pending;
}

/** A flight record that should name who had the CPU: starved, or load over the cores. */
export function wantsTopSample(hold: { verdict?: unknown; load1?: unknown; cores?: unknown } | undefined | null): boolean {
  if (!hold) return false;
  if (hold.verdict === 'starved') return true;
  return typeof hold.load1 === 'number' && typeof hold.cores === 'number' && hold.cores > 0 && hold.load1 > hold.cores;
}

/** Tests: replace the runner and the deadline, or (no argument) restore both and the rate limit. */
export function _topSampleForTest(o?: { run?: TopRunner; deadlineMs?: number }): void {
  run = o?.run ?? runChildren;
  deadlineMs = o?.deadlineMs ?? TOP_DEADLINE_MS;
  last = null;
}
