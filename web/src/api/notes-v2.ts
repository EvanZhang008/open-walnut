import { apiGet, apiPut, apiPost, apiDelete } from './client';
import { ApiError } from './api-error';
import { getLeaderPresence } from './leader-presence';
import { writeRetryable } from './write-retry';
import { SEND_TIME_UPLOAD_BUDGET_MS, withUploadRetry } from './upload-retry';
import { noteDocKey, publishDocSaved, rememberDocSave } from '@/stores/file-save-signal';
import { setWikiLinkMoves } from '@/components/notes/wiki-link/resolve-wiki-link';
import type { NotesNoAnswer } from './notes-index-state';
import type { MoveMap } from '../../../src/core/artifacts/unify/map';

export interface NoteTreeNode {
  name: string;
  path: string;
  type: 'file' | 'folder';
  /**
   * For files: 'note' = markdown (open in editor), 'attachment' = image/pdf
   * (preview via attachmentUrl, never markdown-load). Absent on folders and on
   * older payloads (treat absent file as 'note').
   */
  kind?: 'note' | 'attachment';
  children?: NoteTreeNode[];
}

/**
 * URL for a vault attachment (image/pdf) — the single notes-owned endpoint that
 * streams the file with the right content-type (incl. pdf). Used by the tree
 * preview and ![[embed]] rendering. `path` is vault-relative.
 *
 * `notePath` (the note doing the embedding) is sent when known so the server can
 * break duplicate-filename ties by proximity: a real vault has the same image
 * name (`Untitled 5.png`, `image.jpg`) in many `_attachment/` folders, and
 * without it the embed can render a picture belonging to an unrelated note.
 */
export function attachmentUrl(path: string, notePath?: string): string {
  const params = new URLSearchParams({ path });
  if (notePath) params.set('note', notePath);
  return `/api/notes-v2/attachment?${params}`;
}

/**
 * Upload a pasted image INTO THE VAULT (an `_attachment/` folder beside the
 * note). Returns the vault-relative path — the `![[...]]` embed target — so the
 * markdown on disk stays Obsidian-portable (vs. the chat-only /api/images store).
 * A dropped connection or restarting server is waited out (upload-retry.ts).
 */
export async function uploadNoteAttachment(
  notePath: string,
  data: string,
  mediaType: string,
): Promise<{ path: string; name: string }> {
  return withUploadRetry(() => apiPost<{ ok: boolean; path: string; name: string }>('/api/notes-v2/attachment', {
    notePath,
    data,
    mediaType,
  }, { timeoutMs: 60_000 }), { budgetMs: SEND_TIME_UPLOAD_BUDGET_MS });
}

/**
 * Reveal / open a vault file or folder on the local machine (context menu):
 * 'finder' = Reveal in Finder, 'app' = open with the default app (Word/Excel/
 * Preview…), 'vscode' = open in VS Code, 'path' = just resolve (for Copy path).
 * Returns the absolute path. Local console only (400 in cloud mode).
 */
export async function revealNote(
  path: string,
  mode: 'finder' | 'app' | 'vscode' | 'path',
): Promise<string> {
  const res = await apiPost<{ ok: boolean; fullPath: string }>('/api/notes-v2/reveal', { path, mode });
  return res.fullPath;
}

export interface NoteListItem {
  path: string;
  name: string;
  /** Stable note id (frontmatter). Empty string before the index has stamped it. */
  id?: string;
  /** Display title (first H1, then basename). Falls back to `name` when absent. */
  title?: string;
  /** A locked note (docs/reference/locked-notes.md): its text opens only with the master password. */
  locked?: true;
  /** A hidden note: plain text no agent tool reads, covered on the Notes page until Show. */
  hidden?: true;
}

/** ● exact / ○ semantic / ◐ both / ▣ attachment — the hybrid-search match label (§1.2). */
export type MatchType = 'exact' | 'semantic' | 'both' | 'attachment';
/** Link edge resolution state (§1.2). */
export type LinkStatus = 'resolved' | 'unresolved' | 'ambiguous';

export interface SearchResult {
  path: string;
  /**
   * Basename (no .md). Optional: the hybrid `/search` payload (§1.2 #8) carries
   * `title`, NOT `name` — only the legacy back-compat rows ever set it. Consumers
   * read `title || name`.
   */
  name?: string;
  snippet: string;
  /** Stable note id (dedupe key); may be absent on the legacy/back-compat shape. */
  id?: string;
  /** Display title. */
  title?: string;
  /** Which leg(s) matched — drives the ●/◐/○ glyph + word badge. */
  matchType?: MatchType;
  /** Unified rank score (exact/both never below purely-semantic). */
  score?: number;
  stringScore?: number;
  semanticScore?: number;
  matchedTags?: string[];
  /** Folder whose NAME matched the query (query "dairy" → "Areas/Journal/Dairy"). */
  folderMatch?: string;
  /** Section heading that matched the query (query "rye" → "RYE") — also the
   *  jump anchor when a result row is clicked. */
  headingMatch?: string;
}

/** A folder whose NAME matched the search query — rendered above the note rows. */
export interface SearchFolderGroup {
  /** Vault-relative folder path. */
  path: string;
  /** Basename (the segment that matched). */
  name: string;
  /** How many notes under it matched (counted pre-cap, so honest for big folders). */
  noteCount: number;
}

export interface BacklinkResult {
  path: string;
  name: string;
  snippet: string;
  id?: string;
  title?: string;
  /** 'resolved' | 'ambiguous' — ambiguous edges are shown, not hidden. */
  status?: LinkStatus;
  /** When status==='ambiguous': candidate target ids/paths the link could mean. */
  candidates?: string[];
}

/** Forward link of a note (GET /links). */
export interface ForwardLink {
  dstId: string | null;
  dstName: string;
  status: LinkStatus;
  title?: string;
  path?: string;
}

/** Index health/observability (GET /index/status). */
export interface IndexStatus {
  docCount: number;
  lastRebuild: string | null;
  schemaVersion: number;
  embedState: 'idle' | 'embedding' | 'unavailable';
  embedProgress?: { done: number; total: number };
  dbSizeBytes: number;
  rebuilding?: boolean;
  degraded?: 'semantic-unavailable';
}

/**
 * `priority: 'low'` is for warming a cache nobody is looking at yet (the app's
 * idle prefetch): it waits for a free connection instead of competing with the
 * page the user is on.
 */
export interface CorpusFetchOptions {
  priority?: 'low';
}
/** `scanned`: have the server look for files changed while it was down first, if it has yet to. */
export interface NotesListFetchOptions extends CorpusFetchOptions {
  scanned?: boolean;
}

export async function fetchNotesTree(opts?: CorpusFetchOptions): Promise<NoteTreeNode[]> {
  const res = await apiGet<{ tree: NoteTreeNode[] }>('/api/notes-v2', undefined, opts);
  return res.tree;
}

export async function fetchNoteContent(
  notePath: string,
  opts?: CorpusFetchOptions,
): Promise<{ content: string; updatedAt: string; contentHash: string }> {
  // A note deleted since it was opened (a restored tab, a link to it) is an expected answer: the
  // caller shows it as gone, so the 404 is no error in the log.
  return apiGet<{ content: string; updatedAt: string; contentHash: string }>(`/api/notes-v2/content/${notePath}`, undefined, { ...opts, quietStatuses: [404] });
}

export async function saveNoteContent(
  notePath: string,
  content: string,
  expectedHash?: string,
  /** Mount id of the surface saving, for the browser-local doc-saved signal. */
  origin?: string,
  /** The id it goes out under, when someone asks later what became of it (noteSaveLanded). */
  opId?: string,
): Promise<{ updatedAt: string; contentHash: string; id?: string }> {
  // `id` is the stamped-at-create-time frontmatter id; returned so the FE can refresh
  // its expected hash without a spurious 409 (§2 identity contract).
  // A save that names the hash it was edited from has two designed refusals, both handled by the
  // editor: 409 (changed meanwhile, merged) and 410 (deleted meanwhile, its text held).
  const res = await apiPut<{ ok: boolean; updatedAt: string; contentHash: string; id?: string }>(
    `/api/notes-v2/content/${notePath}`, { content, expectedHash },
    { ...(expectedHash ? { quietStatuses: [409, 410] } : {}), ...(opId ? { opId } : {}) },
  );
  // Every note write goes through here, so this is where the other mounted views
  // of the SAME note learn about it (see stores/file-save-signal.ts). Note: the
  // bytes on disk are `content` PLUS any id the server stamped, so the content is
  // only announced when the hash proves it round-tripped unchanged — a sibling
  // that can't adopt bytes re-reads instead of adopting the wrong ones.
  publishDocSaved({
    key: noteDocKey(notePath),
    contentHash: res.contentHash,
    ...(res.id && !content.includes(`id: ${res.id}`) ? {} : { content }),
    origin: origin ?? 'anonymous',
  });
  return res;
}

/**
 * Did the save that went out under `opId` to `notePath` get into the note? True with the version it made
 * (null: the answer was kept without it), false, or null when nobody can say.
 *
 * It is the same request again with no text in it. The server answers an id it knows with that id's first
 * answer, also while the first is still running (src/web/middleware/op-id.ts, for 30 days). An id it does
 * not know is refused for having no text, so nothing is ever written by asking, on the Mac or on a host
 * that stands in for it; and that refusal is then the id's answer, so a save still on the wire is refused
 * too when it comes. A host standing in for the Mac (leader-presence.ts) knows only its own saves, and a
 * save the server's restart cut may be in or not: both say null.
 */
export async function noteSaveLanded(notePath: string, opId: string): Promise<{ landed: true; contentHash: string | null } | { landed: false } | null> {
  try {
    const first = await apiPut<{ contentHash?: string }>(`/api/notes-v2/content/${notePath}`, {}, { opId, quietStatuses: [400, 409, 410, 423] });
    return { landed: true, contentHash: first?.contentHash ?? null };
  } catch (err) {
    if (writeRetryable(err)) throw err; // no answer yet: the caller asks again
    const code = (err as { body?: { error?: { code?: unknown } } }).body?.error?.code;
    // Not every 4xx is the id's own answer: signed out, too slow and too many are said before the id is looked at, or not kept.
    const refused = err instanceof ApiError && err.status < 500 && ![401, 408, 429].includes(err.status) && code !== 'op_cut_by_restart' && code !== 'op_id_reused';
    return refused && getLeaderPresence().answers ? { landed: false } : null;
  }
}

export async function deleteNote(notePath: string): Promise<void> {
  await apiDelete(`/api/notes-v2/content/${notePath}`);
}

/**
 * Encode a vault-relative path for use INSIDE a URL path (per-segment, keeping
 * the `/` separators). Without this, a folder named `Q1#drafts` truncates at
 * `#` (fragment) and the DELETE lands on sibling `Q1` — recursive data loss.
 */
function encodePathForUrl(p: string): string {
  return p.split('/').map(encodeURIComponent).join('/');
}

/** Delete a binary attachment (png/pdf/docx/…) — the note route force-appends .md. */
export async function deleteAttachment(attachmentPath: string): Promise<void> {
  await apiDelete(`/api/notes-v2/attachment/${encodePathForUrl(attachmentPath)}`);
}

/** Recursively delete a folder (notes + attachments + subfolders). Destructive. */
export async function deleteFolder(folderPath: string): Promise<void> {
  await apiDelete(`/api/notes-v2/folder/${encodePathForUrl(folderPath)}`);
}

/**
 * Make a note that must not exist yet: create-only (POST /api/v1/notes), so a name already
 * taken answers 409 instead of an overwrite. A PUT here would have replaced that note's
 * text with `content`, which is how New note and quick capture used to make files.
 */
export async function createNote(notePath: string, content = ''): Promise<{ path: string; contentHash: string; updatedAt: string }> {
  const res = await apiPost<{ path: string; contentHash: string; updatedAt: string }>(
    '/api/v1/notes', { path: notePath, content }, { quietStatuses: [409] },
  );
  // The server's notes:updated for this write is our own echo, never another writer's.
  if (res?.contentHash) rememberDocSave(noteDocKey(res.path || notePath), res.contentHash);
  return res;
}

/** Every file path in a tree, notes and attachments alike. */
export function treeFilePaths(nodes: NoteTreeNode[], acc: Set<string> = new Set()): Set<string> {
  for (const n of nodes) {
    if (n.type === 'folder') {
      if (n.children) treeFilePaths(n.children, acc);
    } else {
      acc.add(n.path);
    }
  }
  return acc;
}

export async function moveNote(from: string, to: string): Promise<void> {
  await apiPost('/api/notes-v2/move', { from, to });
}

export async function createFolder(folderPath: string): Promise<void> {
  await apiPost('/api/notes-v2/folder', { path: folderPath });
}

/** Back-compat string search (mode defaults to hybrid server-side); returns rows only. */
export async function searchNotes(query: string): Promise<SearchResult[]> {
  const res = await apiGet<{ results: SearchResult[] }>('/api/notes-v2/search', { q: query });
  return res.results;
}

/**
 * Hybrid search (§1.2 #8): string + semantic in one deduped, labeled list. Returns
 * the full payload incl. `degraded` so the UI can show a "semantic unavailable" hint.
 */
export async function searchNotesHybrid(
  query: string,
  opts: { mode?: 'hybrid' | 'string' | 'semantic'; limit?: number; signal?: AbortSignal } = {},
): Promise<NotesSearchPayload> {
  const params: Record<string, string> = { q: query };
  if (opts.mode) params.mode = opts.mode;
  if (opts.limit) params.limit = String(opts.limit);
  return apiGet<NotesSearchPayload>('/api/notes-v2/search', params, { signal: opts.signal });
}

export interface NotesSearchPayload {
  results: SearchResult[];
  /** Folders whose name matched — absent when none did. */
  folders?: SearchFolderGroup[];
  /** Content-bearing query words (server-tokenized, stopwords removed) — used
   *  for token-wise title/folder highlighting. Absent on older servers. */
  queryTokens?: string[];
  degraded?: 'semantic-unavailable';
  /** Set only on a replica whose copy leaves notes out (the Mac keeps them): its sentence says so. */
  partial?: { why: string; message: string };
}

export async function fetchBacklinks(notePath: string, opts?: { signal?: AbortSignal }): Promise<BacklinkResult[]> {
  const res = await apiGet<{ backlinks: BacklinkResult[] }>(`/api/notes-v2/backlinks/${notePath}`, undefined, opts);
  return res.backlinks;
}

/** Forward links of a note (optional, for relations/debug). */
export async function fetchForwardLinks(notePath: string): Promise<ForwardLink[]> {
  const res = await apiGet<{ links: ForwardLink[] }>(`/api/notes-v2/links/${notePath}`);
  return res.links ?? [];
}

/**
 * The vault's notes. `unfinished`: why the list cannot say that a note is not there. The server made
 * it from the files, whose names are not the notes' titles ('indexing', 'index_failed'; also before
 * the first list came), or it has yet to look for files changed while it was down ('scanning': whole
 * but for those, and it looks at once when it is asked with `scanned`). Whatever would make a note for
 * what the list lacks asks `resolveWikiLinkTarget`, which answers 'unknown' then; a link is drawn by
 * `drawnAsMissing`.
 */
export interface NotesList {
  notes: NoteListItem[];
  unfinished: NotesNoAnswer | 'scanning' | null;
}

export async function fetchNotesList({ scanned, ...opts }: NotesListFetchOptions = {}): Promise<NotesList> {
  const res = await apiGet<{ notes: NoteListItem[]; moves?: MoveMap | null; unfinished?: string }>('/api/notes-v2/list', scanned ? { scanned: '1' } : undefined, opts);
  setWikiLinkMoves(res.moves);
  // Whatever the server's word for it: only a list without one is whole.
  const why = res.unfinished;
  return { notes: res.notes, unfinished: !why ? null : why === 'index_failed' || why === 'scanning' ? why : 'indexing' };
}

/** A vault tag with its usage count (frequency-ranked, desc) — §1.2 #11. */
export interface TagCount {
  tag: string;
  count: number;
}

/**
 * Fetch all vault tags, frequency-ranked, for the `#tag` autocomplete.
 * Degrades gracefully to `[]` if the index/endpoint is not yet available so
 * manual typing still works (the autocomplete shows only the "Create" row).
 */
export async function fetchTags(opts?: CorpusFetchOptions): Promise<TagCount[]> {
  const res = await apiGet<{ tags: TagCount[] }>('/api/notes-v2/tags', undefined, opts);
  return res.tags ?? [];
}

/** A note carrying a given tag (newest first) — §1.2 #12. */
export interface TagNoteItem {
  id: string;
  title: string;
  path: string;
  snippet: string;
  modified: string;
}

/** Notes carrying a tag, newest first (P1 browse; endpoint already shipped). */
export async function fetchTagNotes(tag: string): Promise<TagNoteItem[]> {
  const res = await apiGet<{ notes: TagNoteItem[] }>(`/api/notes-v2/tags/${encodeURIComponent(tag)}/notes`);
  return res.notes ?? [];
}

/** Targeted tag rewrite across carrying notes (§1.2 #13). */
export async function renameTag(from: string, to: string): Promise<{ ok: boolean; updated: number }> {
  return apiPost<{ ok: boolean; updated: number }>('/api/notes-v2/tags/rename', { from, to });
}

/** Index health/observability (§1.2 #14). */
export async function fetchIndexStatus(): Promise<IndexStatus> {
  return apiGet<IndexStatus>('/api/notes-v2/index/status');
}

/** Drop + rebuild the structural sidecar (admin/Settings) — §1.2 #15. */
export async function rebuildIndex(): Promise<{ ok: boolean; rebuilding: boolean }> {
  return apiPost<{ ok: boolean; rebuilding: boolean }>('/api/notes-v2/index/rebuild');
}
