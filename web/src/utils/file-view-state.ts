/**
 * Persisted per-file view state for the Files panel (SessionFileExplorer +
 * FileContentView).
 *
 * Four things survive a panel close / reload / session switch:
 *  - which FILE was open in the preview pane, keyed per host+SCOPE, so reopening
 *    Files lands you back on the file you were reading instead of the empty
 *    "Select a file to preview" pane;
 *  - the browser-style BACK/FORWARD history of files read under that scope;
 *  - the SCROLL OFFSET (and preview/source mode) of each file, keyed per
 *    host+path, so reopening a long doc resumes where you stopped reading
 *    instead of jumping to the top;
 *  - where a VIDEO or an audio file was left, in the same per-file record, so it goes
 *    on from there wherever it is opened next (beside a chat, in the viewer, a tab).
 *
 * SCOPE = one session, not a directory. The scope has to satisfy two opposing
 * requirements, and getting either wrong is a shipped bug:
 *
 *  1. STABLE WITHIN a session. The panel is entered two ways that resolve to
 *     DIFFERENT tree roots — the Files chip roots at the session cwd, a file-path
 *     click in the chat roots at the clicked file's PARENT dir. Keying by root
 *     meant those two never met (the click wrote `…:/repo/src/web`, the chip read
 *     `…:/repo`), so the chip always reopened on the empty preview pane.
 *
 *  2. UNIQUE ACROSS sessions. Fixing (1) by keying on the session CWD traded one
 *     bug for a worse one: two sessions in the same repo share a cwd, so they
 *     shared a key and leaked each other's open file and history — "I open a file
 *     in session 1, go to session 2, and it's remembered there too". Sessions are
 *     completely isolated, so the key must be the SESSION ID, which is unique by
 *     construction and independent of where the tree happens to be rooted.
 *
 * Callers pass `session:<id>`. Scope falls back to the tree root only for callers
 * that genuinely have no session (the standalone FileViewer overlay).
 *
 * All of it is pure navigation comfort — a miss just means "start at the top", so
 * every read is best-effort and a corrupt/denied localStorage is non-fatal.
 * The scroll map is capped (LRU by write order) so a long-lived browser profile
 * can't grow it without bound.
 */

const LS_SELECTED_FILE = 'open-walnut-file-explorer-selected';
const LS_SCROLL = 'open-walnut-file-view-scroll';
const LS_HISTORY = 'open-walnut-file-explorer-history';

/** Max files remembered in one scope's back/forward history. Oldest drop first. */
export const HISTORY_MAX_ENTRIES = 50;

/** Max remembered files' scroll offsets. Oldest-written entries are dropped. */
const SCROLL_MAX_ENTRIES = 300;

/** Below this offset there's nothing worth restoring — treat as "top". */
const SCROLL_MIN_PERSIST = 24;

/** Separator between host and path in a scroll-map key. A space can't appear in
 *  a host, and any path spaces are unambiguous after the first separator.
 *  Deliberately NOT a raw NUL byte: a literal \0 in this source made git
 *  classify the file as binary, so the change had no reviewable diff. */
const KEY_SEP = ' ';

/** A view of a file the reading place was measured in: the source editor, the read-only
 *  code view, the markdown render, the editable markdown, the HTML page. */
export type FileViewKind = 'cm' | 'pre' | 'md' | 'wys' | 'html';

export interface FileScrollState {
  /** Scroll offset of the view's scroll container, in px, as measured in `topIn`. */
  top: number;
  /** true = the user had switched a md/html file to Source view. */
  source?: boolean;
  /** The source line at the top of the view (1-based): the place Preview and Source share,
   *  so a switch or a reopen in the other view lands on the same passage (utils/reading-line.ts). */
  line?: number;
  /** The view `top` was measured in: a pixel offset means nothing in another view, where lines
   *  are other heights (2026-11-11: a Preview offset reopened Source at line 237, not 10).
   *  Absent on entries from before, which are taken for any view. */
  topIn?: FileViewKind;
  /** Seconds into a video or an audio file, and how long that file was: one recorded again under the
   *  same name is another film, and starts over. */
  mediaAt?: number;
  mediaLen?: number;
}

/** Where a saved place puts `kind`'s view: its line when the view can find one (not the HTML
 *  page), else its pixel offset when that was measured there, else nothing (the top). */
export function placeForView(saved: FileScrollState | null, kind: FileViewKind): { line: number } | { top: number } | null {
  if (!saved) return null;
  if (kind !== 'html' && saved.line !== undefined && saved.line >= 1) return { line: saved.line };
  if (saved.topIn === undefined || saved.topIn === kind) return saved.top > 0 ? { top: saved.top } : null;
  return null;
}

/**
 * The scope for a session's Files panel. Prefixed so a session id can never
 * collide with the path-shaped fallback scope of a session-less caller.
 */
export function sessionScope(sessionId: string): string {
  return `session:${sessionId}`;
}

/** Normalize a scope so `/repo` and `/repo/` share one key. Session scopes have
 *  no trailing slash to strip, so this is a no-op for them. */
function normScope(scope: string): string {
  return scope.replace(/\/+$/, '') || '/';
}

function selectedKey(host: string | undefined, scope: string): string {
  return `${LS_SELECTED_FILE}:${host ?? 'local'}:${normScope(scope)}`;
}

function historyKey(host: string | undefined, scope: string): string {
  return `${LS_HISTORY}:${host ?? 'local'}:${normScope(scope)}`;
}

function scrollKey(host: string | undefined, path: string): string {
  // This machine has two names among the callers: none, and '__local__'.
  return `${host && host !== '__local__' ? host : 'local'}${KEY_SEP}${path}`;
}

// ── Selected file (per host + scope) ──

export function loadSelectedFile(host: string | undefined, scope: string): string | null {
  try {
    return localStorage.getItem(selectedKey(host, scope));
  } catch {
    return null; // denied
  }
}

export function saveSelectedFile(host: string | undefined, scope: string, path: string | null): void {
  try {
    if (path) localStorage.setItem(selectedKey(host, scope), path);
    else localStorage.removeItem(selectedKey(host, scope));
  } catch { /* quota/denied */ }
}

// ── Back/forward history (per host + scope) ──

/**
 * One history stop. `line` is set when the visit was a POSITIONED navigation —
 * a reference-panel jump, a go-to-definition, or the stamped "you were here"
 * position recorded on the entry being jumped AWAY from — so Back/Forward
 * return to the exact line, editor-style, not just the file.
 */
export interface FileHistoryEntry {
  path: string;
  line?: number;
  /** When it was opened (ms since epoch), for "Recent". Older stacks have none. */
  at?: number;
}

/**
 * A browser-style history stack for the preview pane. `entries` is oldest-first,
 * `index` points at the currently-shown file. Back = index-1, Forward = index+1.
 */
export interface FileHistory {
  entries: FileHistoryEntry[];
  index: number;
}

const EMPTY_HISTORY: FileHistory = { entries: [], index: -1 };

function sanitizeEntry(raw: unknown): FileHistoryEntry | null {
  // Legacy shape: a bare path string (pre-line-aware stacks persist in
  // localStorage indefinitely — migrate on read, forever).
  if (typeof raw === 'string') return raw.length > 0 ? { path: raw } : null;
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<FileHistoryEntry>;
  if (typeof obj.path !== 'string' || obj.path.length === 0) return null;
  const line = typeof obj.line === 'number' && Number.isInteger(obj.line) && obj.line > 0 ? obj.line : undefined;
  const at = typeof obj.at === 'number' && Number.isFinite(obj.at) && obj.at > 0 ? obj.at : undefined;
  return { path: obj.path, ...(line ? { line } : {}), ...(at ? { at } : {}) };
}

function sanitizeHistory(raw: unknown): FileHistory {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return EMPTY_HISTORY;
  const obj = raw as { entries?: unknown; index?: unknown };
  if (!Array.isArray(obj.entries)) return EMPTY_HISTORY;
  const entries = obj.entries.map(sanitizeEntry).filter((e): e is FileHistoryEntry => e !== null);
  if (entries.length === 0) return EMPTY_HISTORY;
  const idx = typeof obj.index === 'number' && Number.isInteger(obj.index) ? obj.index : entries.length - 1;
  // A stored index outside the surviving entries would strand Back/Forward on a
  // hole — clamp it into range instead of trusting the payload.
  return { entries, index: Math.min(Math.max(idx, 0), entries.length - 1) };
}

export function loadFileHistory(host: string | undefined, scope: string): FileHistory {
  try {
    const raw = localStorage.getItem(historyKey(host, scope));
    if (!raw) return EMPTY_HISTORY;
    return sanitizeHistory(JSON.parse(raw) as unknown);
  } catch {
    return EMPTY_HISTORY; // corrupt/denied — no history, buttons stay disabled
  }
}

export function saveFileHistory(host: string | undefined, scope: string, history: FileHistory): void {
  try {
    if (history.entries.length === 0) localStorage.removeItem(historyKey(host, scope));
    else localStorage.setItem(historyKey(host, scope), JSON.stringify(history));
  } catch { /* quota/denied */ }
}

/**
 * Push a newly-opened file, exactly like a browser address-bar navigation:
 *  - re-opening the file already shown is a no-op (no duplicate stack entries)
 *    UNLESS it lands on a different line (a same-file reference jump IS a stop);
 *  - navigating after going Back TRUNCATES the forward tail (that future is gone);
 *  - the stack is capped, dropping oldest entries (index shifts with them).
 */
export function pushFileHistory(history: FileHistory, path: string, line?: number, at?: number): FileHistory {
  const cur = history.entries[history.index];
  if (cur?.path === path && (line === undefined || cur.line === line)) return history;
  const entry: FileHistoryEntry = { path, ...(line ? { line } : {}), ...(at ? { at } : {}) };
  const entries = [...history.entries.slice(0, history.index + 1), entry];
  const overflow = entries.length - HISTORY_MAX_ENTRIES;
  const trimmed = overflow > 0 ? entries.slice(overflow) : entries;
  return { entries: trimmed, index: trimmed.length - 1 };
}

/**
 * Stamp the CURRENT entry with the position the reader is jumping AWAY from, so
 * Back returns to that exact line (what every code editor does on
 * go-to-definition). Plain scrolling deliberately doesn't stamp — only a
 * positioned jump makes the departure point worth pinning; un-lined entries
 * keep resuming via the per-file scroll memory.
 */
export function stampFileHistoryLine(history: FileHistory, path: string, line: number): FileHistory {
  const cur = history.entries[history.index];
  if (!cur || cur.path !== path || cur.line === line) return history;
  const entries = [...history.entries];
  entries[history.index] = { ...cur, line };
  return { entries, index: history.index };
}

/** Drop every occurrence of a path (file deleted since) and re-clamp the index. */
export function removeFromFileHistory(history: FileHistory, path: string): FileHistory {
  if (!history.entries.some((e) => e.path === path)) return history;
  const removedBeforeIndex = history.entries.slice(0, history.index).filter((e) => e.path === path).length;
  const wasCurrent = history.entries[history.index]?.path === path;
  const entries = history.entries.filter((e) => e.path !== path);
  if (entries.length === 0) return EMPTY_HISTORY;
  // Removing the current entry lands on its predecessor (browser-like); removing
  // earlier entries just shifts the index left by however many vanished.
  const index = Math.min(Math.max(history.index - removedBeforeIndex - (wasCurrent ? 1 : 0), 0), entries.length - 1);
  return { entries, index };
}

// ── Per-file scroll offset + view mode ──

type ScrollMap = Record<string, FileScrollState>;

function readScrollMap(): ScrollMap {
  try {
    const raw = localStorage.getItem(LS_SCROLL);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as ScrollMap;
  } catch {
    return {}; // corrupt/denied — start fresh
  }
}

export function loadFileScroll(host: string | undefined, path: string): FileScrollState | null {
  const entry = readScrollMap()[scrollKey(host, path)];
  if (!entry || typeof entry.top !== 'number' || !Number.isFinite(entry.top)) return null;
  return entry;
}

export function saveFileScroll(
  host: string | undefined,
  path: string,
  state: FileScrollState,
): void {
  const key = scrollKey(host, path);
  const map = readScrollMap();
  // Back at the top with default view mode → drop the entry instead of storing a
  // no-op, so "scrolled back up" doesn't leave a stale offset behind.
  const line = state.line !== undefined && Number.isFinite(state.line) && state.line > 1 ? Math.round(state.line) : undefined;
  const { mediaAt, mediaLen } = state.mediaAt !== undefined ? state : map[key] ?? {};
  if (state.top < SCROLL_MIN_PERSIST && !state.source && line === undefined && mediaAt === undefined) delete map[key];
  else {
    // Re-insert last so JSON key order doubles as LRU-by-write for the cap below.
    delete map[key];
    map[key] = {
      top: Math.round(state.top), ...(state.source ? { source: true } : {}),
      ...(line !== undefined ? { line } : {}), ...(state.topIn ? { topIn: state.topIn } : {}),
      ...(mediaAt !== undefined ? { mediaAt, ...(mediaLen !== undefined ? { mediaLen } : {}) } : {}),
    };
  }
  const keys = Object.keys(map);
  if (keys.length > SCROLL_MAX_ENTRIES) {
    for (const k of keys.slice(0, keys.length - SCROLL_MAX_ENTRIES)) delete map[k];
  }
  writeScrollMap(map);
}

/** Closer to the start than this is the start. */
const MEDIA_MIN_S = 1;

/** Closer to the end than this was played through: the next open starts over, never on the last frame. */
function mediaEndZone(duration: number): number {
  return Math.min(3, duration * 0.05);
}

/** Where to go on in a video or audio file `duration` seconds long; null: from the start. */
export function loadMediaPlace(host: string | undefined, path: string, duration: number): number | null {
  const saved = loadFileScroll(host, path);
  const at = saved?.mediaAt;
  if (typeof at !== 'number' || !Number.isFinite(at) || at < MEDIA_MIN_S) return null;
  if (saved?.mediaLen !== undefined && Number.isFinite(duration) && Math.abs(saved.mediaLen - duration) > 0.5) return null;
  // A stream has no end.
  if (Number.isFinite(duration) && at >= duration - mediaEndZone(duration)) return null;
  return at;
}

/** Remember where a video or audio file is; at its start or its end, forget it. */
export function saveMediaPlace(host: string | undefined, path: string, at: number, duration: number): void {
  if (!Number.isFinite(at)) return;
  const key = scrollKey(host, path);
  const map = readScrollMap();
  const rest = map[key];
  if (at >= MEDIA_MIN_S && !(Number.isFinite(duration) && at >= duration - mediaEndZone(duration))) {
    saveFileScroll(host, path, { ...rest, top: rest?.top ?? 0, mediaAt: Math.round(at * 10) / 10, mediaLen: Number.isFinite(duration) ? Math.round(duration * 10) / 10 : undefined });
    return;
  }
  if (rest?.mediaAt === undefined) return;
  delete rest.mediaAt;
  delete rest.mediaLen;
  writeScrollMap(map);
  saveFileScroll(host, path, rest);
}

function writeScrollMap(map: ScrollMap): void {
  try {
    localStorage.setItem(LS_SCROLL, JSON.stringify(map));
  } catch { /* quota/denied */ }
}

/**
 * Carry the remembered scroll offset + Preview/Source choice across a rename —
 * the record for `from` and every record UNDER it, since a directory rename
 * moves whole subtrees.
 *
 * A path-keyed record that stays behind is not merely lost: the same offsets
 * resurface when a file is later created at the old name, so reopening a
 * brand-new file jumped to a stranger's reading position. Matching is
 * SEGMENT-wise (`/a/b` never touches `/a/bc`), and the host is part of the key,
 * so one host's rename can't disturb the other's records.
 *
 * Best-effort and synchronous, like every other write here: a failure just means
 * "start at the top".
 */
export function moveFileViewState(host: string | undefined, from: string, to: string): void {
  try {
    const map = readScrollMap();
    const fromKey = scrollKey(host, from);
    const moves = new Map<string, string>();
    for (const key of Object.keys(map)) {
      if (key === fromKey) moves.set(key, scrollKey(host, to));
      else if (key.startsWith(`${fromKey}/`)) moves.set(key, scrollKey(host, `${to}${key.slice(fromKey.length)}`));
    }
    if (moves.size === 0) return;
    const dests = new Set(moves.values());
    const next: ScrollMap = {};
    for (const [key, value] of Object.entries(map)) {
      // A moved record is re-inserted LAST (it was just touched, so it belongs at
      // the fresh end of the write-order LRU), and it WINS over any record already
      // sitting at the destination name.
      if (moves.has(key) || dests.has(key)) continue;
      next[key] = value;
    }
    for (const [key, dest] of moves) next[dest] = map[key]!;
    writeScrollMap(next);
  } catch { /* corrupt/denied — the offsets are comfort, not data */ }
}

/** Forget the view state of a deleted path and everything under it (segment-wise). */
export function deleteFileViewStateUnder(host: string | undefined, path: string): void {
  try {
    const map = readScrollMap();
    const base = scrollKey(host, path);
    const dead = Object.keys(map).filter((k) => k === base || k.startsWith(`${base}/`));
    if (dead.length === 0) return;
    for (const k of dead) delete map[k];
    writeScrollMap(map);
  } catch { /* corrupt/denied */ }
}
