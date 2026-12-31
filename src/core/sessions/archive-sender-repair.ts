/**
 * The saved tail of a stopped session keeps the sender each row was given when it was saved
 * (cache/transcripts/<sid>.json: a stopped session's tail is frozen, session-projection.ts). A
 * tail saved before the parse learned that a prompt the CLI's scheduler fires again is not the
 * person's (lib/history-session-envelope.ts nonHumanLine) still says `sentBy: "person"` for every
 * fire, and that word is the one agents take for the user's own. A corrected parse alone does not
 * change a frozen tail, so the fires of a /loop would keep reading `person` there.
 *
 * This reads each such session's tail again, the way the saved one was built, and changes ONE
 * thing in the saved file: a row saved as the person's (or with no sender, which every reader
 * takes for the person's) that the parse now says nobody typed takes the parse's sender. It never
 * makes a row the person's, never adds or drops a row, and leaves every other field as it was
 * saved (a row no longer a person's loses `personText`, which only a person's row carries). The
 * file as it was is copied to `backupDir` before its change, so copying it back undoes the change.
 *
 * A file somebody else wrote while its session was read again (the export sweep, a session that
 * started) is left as that writer made it: the copy read before is never written over newer rows.
 *
 * Paced by the caller: one call takes the saved tails in id order after `after`, reads at most
 * `limit` sessions within `budgetMs`, and answers where to go on (`next`). A session whose
 * transcript cannot be read now (its host is away, its file is gone) is named and left as it is;
 * a later call may name it in `sessionIds`. Left alone and counted: a session that is running or
 * idle (the export sweep writes its tail, with the right senders, when it next moves), one no
 * record names, and one the caller's `sessionOf` says to skip (another engine's journal, a
 * hand-over in flight). A read that outlives its deadline ends the call (`stalledOn`): the caller
 * goes on only once that read has ended, so slow reads never pile up on a host.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { TRANSCRIPT_CACHE_DIR } from '../../constants.js';
import { noteDiskWrite } from '../observability/disk-writes.js';

type Sender = 'person' | 'agent' | 'cli';
interface SavedRow { role?: unknown; text?: unknown; timestamp?: unknown; sentBy?: unknown; personText?: unknown }
interface SavedTail { messages?: unknown }

/** `unset`: user rows saved with no sender (tails from before rows carried one); readers take them for the person's. */
export interface SenderCounts { person: number; agent: number; cli: number; unset: number }

export interface ArchiveSenderRepairOptions {
  /** Where each file is copied before its change (absolute, outside Walnut's own folders; made when needed). */
  backupDir: string;
  /** Count what would change and write nothing. */
  dryRun?: boolean;
  /** Start after this session id (the `next` of the call before). */
  after?: string;
  /** Only these sessions (a retry of the ones a call could not read). */
  sessionIds?: readonly string[];
  /** Sessions read in one call at most. */
  limit?: number;
  /** No new session is read once the call has run this long. */
  budgetMs?: number;
  /** One session's read gives up after this long (tests). */
  readMs?: number;
}

export interface ArchiveSenderRepairResult {
  dryRun: boolean;
  backupDir: string;
  /** Saved tails looked at in this call. */
  scanned: number;
  /** Of those, the ones with a row readers take for the person's: only they can hold a wrong one. */
  withPersonRows: number;
  /** Sessions whose transcript was read again. */
  read: number;
  /** Sessions with such a row that were left alone, by why. */
  skipped: { alive: number; noRecord: number; otherEngine: number; handedOver: number };
  /** Sessions whose transcript could not be read now; unchanged. */
  unreadable: string[];
  /** Sessions whose saved file changed, or which started, while they were read; left as they are. */
  changedMeanwhile: string[];
  /** The session whose read outlived its deadline and ended this call. */
  stalledOn?: string;
  /** Rows of that kind the transcript read again no longer holds (older than its tail): unchanged. */
  unmatchedPersonRows: number;
  /** Each changed file with the rows that changed in it: when, from what, to what, and how the row opens. */
  changed: Array<{ sessionId: string; backup?: string; rows: Array<{ timestamp: string; was: 'person' | 'unset'; to: Sender; opens: string }> }>;
  rowsChanged: number;
  /** The senders of the user rows of the tails looked at, before and after. */
  before: SenderCounts;
  after: SenderCounts;
  /** The id to pass as `after` in the next call; absent when every saved tail was looked at. */
  next?: string;
  done: boolean;
}

export interface ArchiveSenderRepairDeps {
  /** A session's tail as it reads now (session-projection.ts buildSessionTranscript). */
  build: (sessionId: string) => Promise<{ messages: ReadonlyArray<SavedRow> }>;
  /** The session's state, with why it is not to be read (`skip`), or undefined when no record names it. */
  sessionOf: (sessionId: string) => Promise<{ status: string; skip?: 'otherEngine' | 'handedOver' } | undefined | null>;
  /** Writes the saved tail only while its file still holds `expectedRaw`; false when it does not (projection-cache.ts writeTranscriptCacheIf). */
  writeIf: (sessionId: string, expectedRaw: string, tail: unknown) => Promise<boolean>;
  /** Tells the companion's copy (projection-cache.ts pushProjectionToCloud). */
  push: (sessionId: string, tail: unknown) => void;
  /** A read that outlived its deadline, still running: the caller holds the next call until it ends. */
  onStalled?: (read: Promise<unknown>) => void;
}

export const REPAIR_DEFAULT_LIMIT = 20;
export const REPAIR_MAX_LIMIT = 200;
export const REPAIR_DEFAULT_BUDGET_MS = 45_000;
/** One session's read: a tail window over a host's link is a second or two. */
const SESSION_READ_MS = 20_000;
/** Ids the answer names at most, per list. */
const NAMED_MAX = 500;
const SAFE_ID = /^[A-Za-z0-9_-]+$/;
const STALLED = Symbol('stalled');

const isSender = (v: unknown): v is Sender => v === 'person' || v === 'agent' || v === 'cli';
/** A user row every reader takes for the person's: saved as theirs, or saved with no sender. */
const readsAsPerson = (r: SavedRow): boolean => r.role === 'user' && (r.sentBy === 'person' || r.sentBy === undefined);
const alive = (status: string): boolean => status === 'running' || status === 'idle';

function tally(rows: readonly SavedRow[], into: SenderCounts): void {
  for (const r of rows) {
    if (r.role !== 'user') continue;
    if (isSender(r.sentBy)) into[r.sentBy]++;
    else if (r.sentBy === undefined) into.unset++;
  }
}

/**
 * The row of `live` that is the saved row `saved`: the same time and the same words. A live row
 * is one saved row's twin only (`taken`), so two rows of one time and one text pair off in order.
 */
function twinOf(saved: SavedRow, live: Map<string, SavedRow[]>, taken: Set<SavedRow>): SavedRow | undefined {
  if (typeof saved.timestamp !== 'string' || !saved.timestamp) return undefined;
  const at = (live.get(saved.timestamp) ?? []).filter((r) => !taken.has(r));
  const sameWords = at.find((r) => r.text === saved.text);
  if (sameWords) return sameWords;
  // A tail saved by an older build may clip or strip a row's text another way: one row at that
  // time that opens with the same words is still that row.
  const opens = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 40) : '');
  return at.length === 1 && opens(at[0]!.text) !== '' && opens(at[0]!.text) === opens(saved.text) ? at[0] : undefined;
}

/** Whether `dir` is `root` or inside it, as the file system resolves both (symlinks followed as far as the path exists). */
async function inside(dir: string, root: string): Promise<boolean> {
  const real = async (p: string): Promise<string> => {
    let at = path.resolve(p);
    const rest: string[] = [];
    for (;;) {
      try { return path.join(await fsp.realpath(at), ...rest.reverse()); } catch { /* not there yet: its parent may be */ }
      const up = path.dirname(at);
      if (up === at) return path.resolve(p);
      rest.push(path.basename(at));
      at = up;
    }
  };
  const [d, r] = await Promise.all([real(dir), real(root)]);
  return d === r || d.startsWith(r + path.sep);
}

const walnutHome = (): string => path.dirname(path.dirname(TRANSCRIPT_CACHE_DIR));
const INSIDE_WALNUT = 'backupDir is inside Walnut\'s own folder: name a folder outside it';

/**
 * The file as it was, kept in `backupDir`: under the session's id, or, when a copy of other
 * content already stands there (an earlier run's, of a tail that changed since), under a name of
 * its own. Never writes over a backup, and never takes the saved tail itself for its backup (a
 * folder that became a link into Walnut's own since the call began). Returns the backup's path.
 */
async function backUp(backupDir: string, sid: string, raw: string, file: string): Promise<string> {
  await fsp.mkdir(backupDir, { recursive: true });
  if (await inside(backupDir, walnutHome())) throw new Error(INSIDE_WALNUT);
  const sameFile = async (target: string): Promise<boolean> => {
    const [b, t] = await Promise.all([fsp.stat(target), fsp.stat(file)]);
    return b.dev === t.dev && b.ino === t.ino;
  };
  const first = path.join(backupDir, `${sid}.json`);
  for (const target of [first, path.join(backupDir, `${sid}.${Date.now()}.json`)]) {
    try {
      await fsp.writeFile(target, raw, { flag: 'wx' });
      noteDiskWrite(target, Buffer.byteLength(raw));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      if ((await fsp.readFile(target, 'utf8').catch(() => null)) !== raw) continue;
    }
    if (await sameFile(target)) throw new Error(`the backup of ${sid} would be the saved tail itself (${target}): nothing was written`);
    return target;
  }
  throw new Error(`no backup of ${sid} could be written in ${backupDir}`);
}

export async function repairArchiveSenders(opts: ArchiveSenderRepairOptions, deps: ArchiveSenderRepairDeps): Promise<ArchiveSenderRepairResult> {
  const startedAt = Date.now();
  const limit = Math.max(1, Math.min(opts.limit ?? REPAIR_DEFAULT_LIMIT, REPAIR_MAX_LIMIT));
  const budgetMs = opts.budgetMs ?? REPAIR_DEFAULT_BUDGET_MS;
  const dryRun = opts.dryRun === true;
  // A backup among the saved tails would be read as one, and one that is the tail itself is no backup.
  if (await inside(opts.backupDir, walnutHome())) throw new Error(INSIDE_WALNUT);
  const counts = (): SenderCounts => ({ person: 0, agent: 0, cli: 0, unset: 0 });
  const out: ArchiveSenderRepairResult = {
    dryRun, backupDir: opts.backupDir, scanned: 0, withPersonRows: 0, read: 0,
    skipped: { alive: 0, noRecord: 0, otherEngine: 0, handedOver: 0 }, unreadable: [], changedMeanwhile: [],
    unmatchedPersonRows: 0, changed: [], rowsChanged: 0, before: counts(), after: counts(), done: false,
  };
  const name = (list: string[], sid: string) => { if (list.length < NAMED_MAX) list.push(sid); };

  let ids: string[];
  if (opts.sessionIds) ids = [...new Set(opts.sessionIds.filter((id) => SAFE_ID.test(id)))].sort();
  else {
    const names = await fsp.readdir(TRANSCRIPT_CACHE_DIR).catch(() => [] as string[]);
    ids = names.filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -'.json'.length)).filter((id) => SAFE_ID.test(id)).sort();
  }
  if (opts.after !== undefined) ids = ids.filter((id) => id > opts.after!);

  for (const sid of ids) {
    if (out.read >= limit || Date.now() - startedAt >= budgetMs) return out;
    out.next = sid;
    const file = path.join(TRANSCRIPT_CACHE_DIR, `${sid}.json`);
    let raw: string;
    let tail: SavedTail;
    try {
      raw = await fsp.readFile(file, 'utf8');
      tail = JSON.parse(raw) as SavedTail;
    } catch { continue; }
    const rows = Array.isArray(tail?.messages) ? tail.messages as SavedRow[] : null;
    if (!rows) continue;
    out.scanned++;
    tally(rows, out.before);
    const persons = rows.filter(readsAsPerson);
    if (persons.length === 0) { tally(rows, out.after); continue; }
    out.withPersonRows++;

    const session = await deps.sessionOf(sid).catch(() => undefined);
    const leave = !session ? 'noRecord' : alive(session.status) ? 'alive' : session.skip;
    if (leave) { out.skipped[leave]++; tally(rows, out.after); continue; }

    const reading = deps.build(sid).catch(() => null);
    let timer: NodeJS.Timeout | undefined;
    const live = await Promise.race([reading, new Promise<typeof STALLED>((resolve) => { timer = setTimeout(() => resolve(STALLED), opts.readMs ?? SESSION_READ_MS); })]);
    clearTimeout(timer);
    out.read++;
    if (live === STALLED) {
      // Still reading on its host: this call ends here, and the caller starts no other read before it ends.
      name(out.unreadable, sid);
      out.stalledOn = sid;
      tally(rows, out.after);
      deps.onStalled?.(reading);
      return out;
    }
    if (!live || live.messages.length === 0) { name(out.unreadable, sid); tally(rows, out.after); continue; }

    const liveAt = new Map<string, SavedRow[]>();
    for (const r of live.messages) {
      if (r.role !== 'user' || typeof r.timestamp !== 'string') continue;
      liveAt.set(r.timestamp, [...(liveAt.get(r.timestamp) ?? []), r]);
    }
    const changes: Array<{ row: SavedRow; to: Sender }> = [];
    const taken = new Set<SavedRow>();
    // Every saved user row takes its twin, in the file's order; only the person's can change.
    for (const row of rows) {
      if (row.role !== 'user') continue;
      const twin = twinOf(row, liveAt, taken);
      if (twin) taken.add(twin);
      if (!readsAsPerson(row)) continue;
      if (!twin) { out.unmatchedPersonRows++; continue; }
      if (isSender(twin.sentBy) && twin.sentBy !== 'person') changes.push({ row, to: twin.sentBy });
    }
    if (changes.length === 0) { tally(rows, out.after); continue; }

    const report = changes.map((c) => ({
      timestamp: String(c.row.timestamp), was: c.row.sentBy === 'person' ? 'person' as const : 'unset' as const, to: c.to,
      opens: typeof c.row.text === 'string' ? c.row.text.slice(0, 60) : '',
    }));
    let backup: string | undefined;
    if (!dryRun) {
      // The read took seconds: a session that started meanwhile is the export sweep's to write.
      const nowSession = await deps.sessionOf(sid).catch(() => undefined);
      const left = () => { name(out.changedMeanwhile, sid); tally(rows, out.after); };
      if (!nowSession || alive(nowSession.status) || nowSession.skip) { left(); continue; }
      // The backup first, then the check and the write as one step: a file another writer saved
      // since it was read here holds newer rows than this copy, and stays as that writer made it.
      backup = await backUp(opts.backupDir, sid, raw, file);
      const before = rows.map((r) => ({ sentBy: r.sentBy, personText: r.personText, has: 'personText' in r }));
      for (const c of changes) { c.row.sentBy = c.to; delete c.row.personText; }
      if (!(await deps.writeIf(sid, raw, tail))) {
        rows.forEach((r, k) => { r.sentBy = before[k]!.sentBy; if (before[k]!.has) r.personText = before[k]!.personText; else delete r.personText; });
        left();
        continue;
      }
      deps.push(sid, tail);
    } else {
      for (const c of changes) { c.row.sentBy = c.to; delete c.row.personText; }
    }
    out.rowsChanged += changes.length;
    if (out.changed.length < NAMED_MAX) out.changed.push({ sessionId: sid, ...(backup ? { backup } : {}), rows: report });
    tally(rows, out.after);
  }
  delete out.next;
  out.done = true;
  return out;
}
