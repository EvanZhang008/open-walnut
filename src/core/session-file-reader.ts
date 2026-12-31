/**
 * SessionFileReader — unified file access for local and remote session data.
 *
 * Provides a single interface for reading session JSONL files and subagent
 * directories, whether the session ran locally or on a remote host via SSH.
 *
 * Local sessions:  fs.readFile / fs.readdir (async — non-blocking)
 * Remote sessions: DaemonFileReader (WebSocket via walnut-daemon)
 */

import fsp from 'node:fs/promises';
import path from 'node:path';
import { claudeProjectsDir, localClaudeProjectsDir } from './claude-config-dir.js';
import { log } from '../logging/index.js';
import { sortedNames } from '../lib/dir-order.js';
import { isByteCeilingError } from './byte-ceiling.js';
import { linkFailureKind } from '../providers/link-failure.js';
import { isHostAwayError } from './hosts/remote-read-error.js';
import { firstHeldOrKept, prefixFirst } from '../providers/fs-find-core.js';
import { MANIFEST_SUFFIX } from '../providers/transcript-archive-names.js';

// ── Path helpers ──

/**
 * Encode a working directory path the way Claude Code does.
 * Mirrors Claude Code's `sanitizePath` at claude-code-source-code/src/utils/sessionStoragePortable.ts:311:
 *   replaces ALL non-alphanumeric characters with '-', not just '/'.
 * Examples:
 *   /Users/foo/bar       → -Users-foo-bar
 *   /Users/foo-bar/baz   → -Users-foo-bar-baz    (dash gets re-encoded)
 *   /Users/foo_bar/baz   → -Users-foo-bar-baz    (underscore collides with dash)
 * Caveat: paths >200 chars are truncated + hashed by Claude Code, which is not
 * replicated here; callers that rely on exact parity for long paths should use
 * `isSafeForProjectEncoding` to detect and skip, and `sessionFolderPrefix` to
 * narrow a search to the folders such a name can be.
 */
export function encodeProjectPath(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

/** Claude Code's cap on an encoded cwd before it truncates the name and adds a hash. */
const PROJECT_FOLDER_MAX = 200;

/**
 * Returns true if Claude Code would encode this cwd without the >200 char
 * hash-suffix path. Migration callers should skip when this is false (we
 * don't replicate Bun.hash). Most real cwds are far under this limit.
 */
export function isSafeForProjectEncoding(cwd: string): boolean {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-').length <= PROJECT_FOLDER_MAX;
}

/**
 * What the transcript folder of a long cwd (isSafeForProjectEncoding false) starts with:
 * Claude Code names it `<encoded cwd cut to 200 chars>-<hash>` and, looking for a session of
 * such a cwd, reads the projects folders whose name starts with this same prefix (the hash is
 * not computed here).
 * Undefined for a cwd whose folder name is the plain encoding.
 */
export function sessionFolderPrefix(cwd: string): string | undefined {
  const encoded = encodeProjectPath(cwd);
  return encoded.length > PROJECT_FOLDER_MAX ? encoded.slice(0, PROJECT_FOLDER_MAX) + '-' : undefined;
}

/** Build the canonical JSONL path for a session (local absolute path). */
export function canonicalJsonlPath(sessionId: string, cwd: string): string {
  const encoded = encodeProjectPath(cwd);
  return path.join(localClaudeProjectsDir(), encoded, `${sessionId}.jsonl`);
}

/** Build the JSONL path in the form `host`'s daemon reads (see claude-config-dir.ts:
 *  the local CLAUDE_CONFIG_DIR when set, else tilde-based). */
export function remoteJsonlPath(sessionId: string, cwd?: string, host?: string): string {
  const root = claudeProjectsDir(host);
  if (cwd) {
    const encoded = encodeProjectPath(cwd);
    return `${root}/${encoded}/${sessionId}.jsonl`;
  }
  return `${root}/*/${sessionId}.jsonl`;
}

/** Build the subagents directory path (local absolute). */
export function subagentDirPath(sessionId: string, cwd: string): string {
  const encoded = encodeProjectPath(cwd);
  return path.join(localClaudeProjectsDir(), encoded, sessionId, 'subagents');
}

/** Build the dynamic-workflow run-manifest directory (local absolute).
 *  Claude Code writes one `wf_<runId>.json` per workflow run here, plus a
 *  `subagents/workflows/wf_<runId>/` dir holding per-agent transcripts. */
export function workflowManifestDirPath(sessionId: string, cwd: string): string {
  const encoded = encodeProjectPath(cwd);
  return path.join(localClaudeProjectsDir(), encoded, sessionId, 'workflows');
}

// ── Async file-existence check ──

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

// ── JSONL content helpers ──

/**
 * Extract the working directory from JSONL content.
 * Claude Code writes `cwd` on the first `type: "user"` entry.
 */
export function extractCwdFromJsonlContent(content: string): string | undefined {
  for (const line of content.split('\n')) {
    // Only a line that names a cwd can answer: the others are not parsed (2026-11-24: a transcript
    // whose user lines carry none was JSON-parsed whole here, on the loop, on every full read).
    if (!line || !line.includes('"cwd"')) continue;
    try {
      const entry = JSON.parse(line);
      if ((entry.type === 'user' || entry.type === 'human') && entry.cwd) {
        return entry.cwd;
      }
    } catch (err) {
      log.session.debug('failed to parse JSONL line while extracting cwd', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return undefined;
}

// ── Interface ──

export interface SessionFileReader {
  /** Read a file's contents. Returns null if the file doesn't exist or on error. */
  readFile(filePath: string): Promise<string | null>;
  /** List directory entries. Returns empty array if dir doesn't exist or on error. */
  listDir(dirPath: string): Promise<string[]>;
  /** Locate a session's canonical JSONL under ~/.claude/projects (recursive find).
   *  Returns { content, path } or null. Used to resolve the project dir when cwd
   *  is unknown/unsafe, without a caller-side fs scan. */
  findSession(sessionId: string, cwd?: string): Promise<{ content: string; path: string } | null>;
  /** The same find, path only (no read of the transcript). A long `cwd` narrows it first
   *  to the folders its hashed name can be (sessionFolderPrefix). */
  findSessionPath(sessionId: string, timeoutMs?: number, walked?: { roots: number; dirs?: number }, cwd?: string): Promise<string | null>;
}

// ── Factory ──

/**
 * Create the file reader for a session's host.
 *
 * DAEMON-UNIFORM: local (__local__) and remote both go through DaemonFileReader.
 * For local, the reader connects to the in-process localDaemon (auto-started via
 * ensureRunning) instead of touching fs directly. This is the single file-access
 * pass — no local fs bypass — so there is exactly one place to add features like
 * incremental byte reads, and local/remote can never diverge. See src/core/AGENTS.md.
 *
 * NOTE: paths passed to the returned reader should be tilde-based (~/.claude/...)
 * or absolute; the daemon expands ~ via $HOME and reads absolute paths as-is.
 */
export async function createFileReader(host?: string): Promise<SessionFileReader> {
  const { DaemonFileReader } = await import('./daemon-file-reader.js');
  return new DaemonFileReader(host ?? '__local__');
}

// ── High-level helpers ──

/**
 * Find the local JSONL file for a session (async — non-blocking).
 * If cwd provided, check the exact encoded path.
 * Fallback: search all project dirs for the session ID.
 *
 * A session archived on this machine (transcript-archive.ts) answers the path its transcript
 * has when plain, and NOTHING is restored: no file is at that path. Read it through the
 * process manager's file commands (DaemonFileReader), which answer from the archive
 * (transcript-read-through.ts); a start restores it. A caller about to change the file itself
 * (add a line, move it) restores first, by name (restoreArchivedAt), and is listed in
 * tests/providers/transcript-archive-sites-ratchet.test.ts.
 */
export async function findLocalJsonlPath(sessionId: string, cwd?: string): Promise<string | null> {
  const projectsDir = localClaudeProjectsDir();

  if (cwd) {
    const filePath = canonicalJsonlPath(sessionId, cwd);
    if (await fileExists(filePath)) return filePath;
    if (await fileExists(path.join(path.dirname(filePath), sessionId + MANIFEST_SUFFIX))) return filePath;
  }

  // Fallback: search all project directories, a long cwd's own folders first, one access per
  // folder up to FIND_WINDOW at once (in series, 1,910 folders were two loop turns each on the
  // server's own loop); a plain copy first, else the folder that keeps its archive.
  try {
    const dirs = prefixFirst(sortedNames(await fsp.readdir(projectsDir)), cwd ? sessionFolderPrefix(cwd) : undefined);
    const dir = await firstHeldOrKept(dirs, {
      held: (d) => fileExists(path.join(projectsDir, d, `${sessionId}.jsonl`)),
      kept: (d) => fileExists(path.join(projectsDir, d, sessionId + MANIFEST_SUFFIX)),
    });
    if (dir !== null) return path.join(projectsDir, dir, `${sessionId}.jsonl`);
  } catch (err) {
    log.session.debug('failed to scan projects dir for session', {
      projectsDir,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return null;
}

/** Result from readSessionJsonlContent with optional CWD auto-discovery. */
export type ReadSessionResult = {
  content: string;
  source: 'local' | 'stream' | 'outputFile' | 'remote';
  /** CWD extracted from JSONL content — may differ from the cwd parameter when found via fallback search. */
  foundCwd?: string;
  /**
   * Remote absolute path where the JSONL was located. Set only for 'remote'
   * source when the file was found via glob/find fallback (i.e. cwd was
   * missing or unsafe for our path encoding). Callers can cache this to
   * skip the search on the next read.
   */
  resolvedRemotePath?: string;
  /**
   * Char length of the CANONICAL file portion of `content` — i.e. before any
   * synthetic walnut-injected lines were appended. Byte offsets into the
   * on-disk JSONL only map to char offsets within this prefix; the segmented
   * history cache (session-history.ts) must never place a segment boundary
   * past it. Set for 'local'/'remote' sources only.
   */
  canonicalChars?: number;
};

/**
 * Append synthetic walnut-injected user events (from the LEGACY local streams
 * capture file) to canonical JSONL content.
 *
 * ⚠️ LEGACY-ONLY, effectively a no-op in production (2026-08 census). Since the
 * daemon-uniform migration, turn-start markers are written by the DAEMON into
 * its own stream file (appendUserMarker → daemonStreamPath's `…-streams` dir),
 * not into SESSION_STREAMS_DIR (LOG_DIR/streams — verified live: 0 files).
 * Do NOT "fix" this by pointing it at the daemon stream file:
 *   1. Those files reach 100-200 MB (they hold the full stream-json event log);
 *      scanning one on every history fetch is the CPU-starvation family.
 *   2. The merge would contribute NOTHING anyway — parseSessionMessages DELETES
 *      every user row carrying walnutMessageId (synthetic-duplicate strip in
 *      session-history.ts), so merged markers never reach the output. History
 *      identity comes from bindEchoClaims; turn anchoring reads the daemon
 *      stream file directly (session-reconcile.ts fetchStreamTailFold).
 * Kept for old on-disk content and the embedded-* legacy writers. Exported for
 * the incremental/tail history readers, which re-read only a byte range of the
 * canonical file and re-apply the same (no-op) merge for consistency.
 */
export async function mergeSyntheticUserEvents(sessionId: string, content: string): Promise<string> {
  const { SESSION_STREAMS_DIR } = await import('../constants.js');
  const streamFilePath = path.join(SESSION_STREAMS_DIR, `${sessionId}.jsonl`);
  try {
    const streamContent = await fsp.readFile(streamFilePath, 'utf-8');
    const syntheticLines: string[] = [];
    for (const line of streamContent.split('\n')) {
      if (!line.trim()) continue;
      try {
        const evt = JSON.parse(line);
        if (evt.type === 'user' && evt.subtype === 'walnut-injected') {
          syntheticLines.push(line);
        }
      } catch (err) {
        log.session.debug('failed to parse stream event line', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (syntheticLines.length > 0) {
      return content + '\n' + syntheticLines.join('\n');
    }
  } catch {
    // File doesn't exist or can't be read — no synthetic events to merge
  }
  return content;
}

/**
 * The level a failed transcript read is logged at. A host with no link now
 * (`no-link`: a refused SSH dial, DNS down, the pool's cached dial failure, this
 * server shutting down) is not news on every read: the command never reached
 * the host, the pool logged the dial once, and the host's status shows it. So it
 * goes to debug (2026-11-13 health alarm on this line, 2,500 to 4,000 warns a
 * day, more than half of them this). The same for a host Walnut refuses to dial
 * (hosts/link.ts UnknownHostError: turned off, as a sleeping pod's row is,
 * waiting for a yes, or no longer in Settings): nothing was tried, and a page
 * that asked for the conversation still warns in its route. A link lost
 * mid-read, no answer, a timeout or any other error is a real read failure and
 * stays a warn.
 */
export function readFailureLogLevel(err: unknown): 'debug' | 'warn' {
  // By name, as daemon-file-reader.ts does: link.ts stays a lazy import of the readers.
  const refused = err instanceof Error && err.name === 'UnknownHostError';
  return refused || linkFailureKind(err) === 'no-link' ? 'debug' : 'warn';
}

/**
 * Read session JSONL content using the appropriate reader.
 * Tries local paths first, then falls back to remote if host is provided.
 *
 * Returns { content, source, foundCwd } where source indicates where data was read from.
 * foundCwd is extracted from the JSONL content (first user message's cwd field) —
 * useful when the provided cwd was wrong but the session was found via fallback search.
 *
 * `throwOnReadFailure`: when the local daemon read FAILED (as opposed to finding
 * no file) and no fallback had content, throw instead of returning null. The
 * history reader needs the difference: null reads as "this session has no
 * history", and a delta answered that way replaced the client's whole timeline
 * with nothing while the daemon was merely slow (2026-09-28).
 *
 * `localDaemonError`: the caller's own request to the local daemon just went
 * unanswered. Skip the daemon read (a second 30s wait would push the response
 * past the client's 60s deadline) and go straight to the local fallbacks.
 */
export async function readSessionJsonlContent(
  sessionId: string,
  cwd?: string,
  host?: string,
  outputFile?: string,
  opts?: { throwOnReadFailure?: boolean; localDaemonError?: string; knownPath?: string },
): Promise<ReadSessionResult | null> {
  const { SESSION_STREAMS_DIR } = await import('../constants.js');
  const skipDaemonRead = !host && !!opts?.localDaemonError;
  let localReadError: string | null = skipDaemonRead ? opts!.localDaemonError! : null;

  // Helper: attach foundCwd from JSONL content. `canonicalChars` records where
  // the on-disk file ends inside `content` (before synthetic-event append) so
  // byte-offset-based incremental readers know the safe prefix.
  const withFoundCwd = (content: string, source: ReadSessionResult['source'], resolvedRemotePath?: string, canonicalChars?: number): ReadSessionResult => {
    const foundCwd = extractCwdFromJsonlContent(content);
    return {
      content, source,
      ...(foundCwd ? { foundCwd } : {}),
      ...(resolvedRemotePath ? { resolvedRemotePath } : {}),
      ...(canonicalChars !== undefined ? { canonicalChars } : {}),
    };
  };

  // Synthetic walnut-injected user events live in the local streams capture —
  // merge them into canonical content (see mergeSyntheticUserEvents).
  const mergeSyntheticFromLocalStreams = (content: string): Promise<string> =>
    mergeSyntheticUserEvents(sessionId, content);

  // 1. Canonical JSONL — source of truth.
  //    UNIFIED PASS: both local (__local__) and remote sessions read through the
  //    daemon (DaemonFileReader → localDaemon for __local__, SSH daemon for remote).
  //    There is no separate "local fs" bypass — one code path, one place to add
  //    incremental byte reads, trivially decoupled. See src/core/AGENTS.md
  //    "Daemon-uniform file access". Paths come from claude-config-dir.ts: tilde
  //    paths (~/.claude/...) the daemon expands via its own $HOME, or the local
  //    CLAUDE_CONFIG_DIR the local daemon and its CLIs inherit from this server.
  if (!skipDaemonRead) {
    const daemonHost = host ?? '__local__';
    // Timeout: covers cold-start daemon connect (ControlMaster ~15s + tunnel + WS) + file reads.
    // Individual operations have their own timeouts, but getDaemonConnection() may wait in
    // connectingPromises with no timeout — this outer race is the safety net for the API request.
    // Remote gets 120s: a whale session JSONL (>10MB) is read in 1MB fs.readRange
    // chunks (see DaemonFileReader), each a separate RPC. Legitimate multi-MB
    // transfers over a slow network link need more than 30s, which would abort
    // them mid-chunking and make big remote histories unloadable.
    // Local daemon is in-process, so 30s is enough.
    // For a remote host the 120s are IDLE time: 120s without bytes from the host
    // (remote-read-bound.ts boundByProgress). As a total, they would cut any large
    // tail on a slow link every time, so each request would start over and never
    // get it; a read that is still arriving may finish, up to 10 minutes.
    const READ_TIMEOUT = host ? 120_000 : 30_000;
    const READ_CEILING = 600_000;
    const { DaemonFileReader } = await import('./daemon-file-reader.js');
    const reader = new DaemonFileReader(daemonHost);
    // Direct paths first: where an earlier read found this file (`knownPath`),
    // then the cwd-encoded path. Claude Code hashes a cwd whose encoded form
    // exceeds 200 chars, which we don't replicate, so such a cwd has no encoded
    // path and only a remembered path spares the fs.find over every project dir.
    // No `projects/*/` glob: the reader expands a `*` only in the file name.
    const cwdSafeForExactPath = cwd ? isSafeForProjectEncoding(cwd) : false;
    const exactPath = cwdSafeForExactPath ? remoteJsonlPath(sessionId, cwd!, daemonHost) : null;
    const directPaths = [...new Set([opts?.knownPath, exactPath].filter((p): p is string => !!p))];
    // Truthful source label: the transport is always the daemon now, but 'local'
    // vs 'remote' still tells diagnostics which machine the file lived on.
    const srcLabel: ReadSessionResult['source'] = host ? 'remote' : 'local';

    try {
      const read = (async () => {
          for (const directPath of directPaths) {
            const content = await reader.readFile(directPath);
            if (content) return withFoundCwd(await mergeSyntheticFromLocalStreams(content), srcLabel, directPath, content.length);
            // A direct path missed: fall through to find. This happens when
            // the cwd in the session record is a symlink (e.g. /home/user →
            // /local/home/user) and Claude Code stored the file under the
            // resolved path's encoding, or a remembered path went stale.
          }
          const findResult = await reader.findSession(sessionId, cwd);
          if (findResult) return withFoundCwd(await mergeSyntheticFromLocalStreams(findResult.content), srcLabel, findResult.path, findResult.content.length);
          return null;
        })();
      // Marked handled the moment it starts: the bound below awaits an import
      // and its progress clock before it reaches `read`, and a read the pool's
      // failure cache refuses at once would reject with no handler on it yet
      // (caught as an unhandled rejection in a test, 2026-10-24). The awaits
      // below still see the rejection: nothing is swallowed here.
      read.catch(() => {});
      const result = host
        ? await (await import('./hosts/remote-read-bound.js')).boundByProgress(host, read, {
          idleMs: READ_TIMEOUT, ceilingMs: READ_CEILING, windowMs: 10_000,
          message: `Session file read timeout (no data for ${READ_TIMEOUT / 1000}s)`,
        })
        : await Promise.race([
          read,
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error(`Session file read timeout (${READ_TIMEOUT / 1000}s)`)), READ_TIMEOUT),
          ),
        ]);
      if (result) return result;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      // A byte-ceiling refusal is NOT a transport failure and must propagate for
      // BOTH local and remote. The fallbacks below (streams capture, then the
      // outputFile) are the SAME oversized transcript, so they either blow the
      // same ceiling or return nothing — and "nothing" is worse than an error,
      // because the caller (readSessionHistory) has a real answer for this case:
      // degrade to a bounded 4 MB tail. Swallowing it here served an EMPTY
      // history for a 197 MB session (observed: 200 with respBytes=49) while the
      // tail degradation sat unreachable. Not a failure, so not warned here: the
      // caller logs the degrade it chooses.
      if (isByteCeilingError(err)) throw err;
      log.session[readFailureLogLevel(err)]('JSONL read via daemon failed', {
        host: daemonHost, sessionId,
        error: errMsg,
      });
      // For remote this is fatal (no local fallback exists). For local, fall
      // through to the streams-capture fallback below (steps 2-3) rather than
      // throwing — the local daemon may be mid-restart while the streams file
      // (written directly by LocalIO) is still readable.
      if (host) {
        // In the host's own name (a person reads this as the stale-history reason).
        const [{ hostDisplayNameFor, inHostTerms }, { RemoteReadError }, { causeKeyForError }] = await Promise.all([
          import('./hosts/host-display-name.js'), import('./hosts/remote-read-error.js'),
          import('./notifications/error-cause.js'),
        ]);
        const name = await hostDisplayNameFor(host);
        // Judged on the alias form, before the host's name replaces it.
        // Or a failure the link layer marked as its own (the dial gate of a server shutting down, a lost link).
        const unreachable = causeKeyForError({ text: errMsg, host }) !== undefined || linkFailureKind(err) !== null;
        throw new RemoteReadError(`Remote read failed (${name}): ${inHostTerms(errMsg, host, name)}`, host, errMsg, unreachable);
      }
      localReadError = errMsg;
    }
  }

  // 2. Local streaming capture (SESSION_STREAMS_DIR) — fallback for LOCAL sessions only.
  //    Only local sessions create streams files (via LocalIO); remote sessions have no
  //    local output file (RemoteSessionManager.outputFile is a remote:// sentinel).
  //    Useful when the canonical JSONL is missing (e.g. deleted or not yet written).
  //    Direct filename lookup: streams files are renamed to {sessionId}.jsonl
  //    (see SessionIO.renameForSession() in session-io.ts).
  {
    const streamFilePath = path.join(SESSION_STREAMS_DIR, `${sessionId}.jsonl`);
    try {
      const content = await fsp.readFile(streamFilePath, 'utf-8');
      if (content) return withFoundCwd(content, 'stream');
    } catch {
      // File doesn't exist — no stream capture for this session
    }
  }

  // 3. Direct outputFile path (tmp file not yet renamed)
  if (outputFile) {
    try {
      const content = await fsp.readFile(outputFile, 'utf-8');
      if (content) return withFoundCwd(content, 'outputFile');
    } catch {
      // File doesn't exist or can't be read
    }
  }

  if (localReadError && opts?.throwOnReadFailure) throw new Error(`Local read failed: ${localReadError}`);
  return null;
}

/**
 * Read subagent JSONL files for a session.
 * For local sessions: reads from filesystem directly.
 * For remote sessions: uses batched SSH to read all subagent files in one call.
 *
 * Returns a Map<agentId, rawContent> (callers parse the content themselves).
 */
export async function readSubagentContents(
  sessionId: string,
  cwd?: string,
  host?: string,
): Promise<Map<string, string>> {
  // DAEMON-UNIFORM: local and remote both batch-read subagents through the daemon.
  return readSubagentContentsViaDaemon(sessionId, cwd, host ?? '__local__');
}

/** Where a session's own JSONL lives, for the readers of its sibling files: the
 *  path the caller already knows (the history reader caches it), and where to
 *  report a path a find had to learn. A hashed-cwd session's find walks all of
 *  `~/.claude/projects` (seconds on a busy host), so it should happen once. */
export interface SessionJsonlHint {
  path?: string;
  onFound?: (jsonlPath: string) => void;
}

/** Deadline for the path-only find a data-dir lookup may need: the subagent and
 *  workflow routes poll it, and an answer must not wait on a whole-tree walk. */
const DATA_DIR_FIND_TIMEOUT_MS = 15_000;

/**
 * The places a session's data dir (`~/.claude/projects/<enc>/<sid>`, holding
 * `subagents/` and `workflows/`) may be, in the order to try, without reading
 * anything: the folder of the JSONL an earlier read found (it also covers a
 * symlinked cwd, which Claude Code encodes by its resolved path), then the
 * cwd-encoded tilde path when cwd is known + safe (where a cwd migration moved
 * the files when the remembered path went stale). With neither, one path-only
 * fs.find, never a read of the transcript itself, which can be tens of MB.
 * Readers take the first candidate that holds the file.
 */
export async function sessionDataDirCandidates(
  sessionId: string,
  cwd: string | undefined,
  host: string,
  jsonl?: SessionJsonlHint,
): Promise<string[]> {
  const dirs: string[] = [];
  if (jsonl?.path) dirs.push(jsonl.path.replace(/\.jsonl$/, ''));
  if (cwd && isSafeForProjectEncoding(cwd)) dirs.push(`${claudeProjectsDir(host)}/${encodeProjectPath(cwd)}/${sessionId}`);
  if (dirs.length > 0) return [...new Set(dirs)];
  const reader = await createFileReader(host);
  try {
    // ~/.claude/projects/<enc>/<sid>.jsonl
    const found = await reader.findSessionPath(sessionId, DATA_DIR_FIND_TIMEOUT_MS, undefined, cwd);
    if (found) {
      jsonl?.onFound?.(found);
      return [found.replace(/\.jsonl$/, '')];
    }
  } catch (err) {
    log.session.debug('session data dir resolve via fs.find failed', {
      host, sessionId, error: err instanceof Error ? err.message : String(err),
    });
  }
  return [];
}

/**
 * Read a single subagent JSONL file by agentId.
 * Returns the raw content string, or null if not found.
 */
export async function readSingleSubagentContent(
  sessionId: string,
  agentId: string,
  cwd?: string,
  host?: string,
  jsonl?: SessionJsonlHint,
): Promise<string | null> {
  // DAEMON-UNIFORM: local and remote both read the single subagent file via the
  // daemon. Never a `projects/*/` glob: the reader expands a `*` only in the file
  // name, so a glob in the folder part matches nothing.
  const daemonHost = host ?? '__local__';
  const { DaemonFileReader } = await import('./daemon-file-reader.js');
  const reader = new DaemonFileReader(daemonHost);
  for (const dir of await sessionDataDirCandidates(sessionId, cwd, daemonHost, jsonl)) {
    try {
      const content = await reader.readFile(`${dir}/subagents/agent-${agentId}.jsonl`);
      if (content) return content;
    } catch (err) {
      log.session.debug('single subagent read via daemon failed', {
        host: daemonHost, sessionId, agentId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return null;
}

/**
 * Resolve a session's subagents/ directory path (no reads): the cwd-encoded path
 * when cwd is known + safe, else one path-only fs.find. Exported for
 * session-changes' per-file subagent cache, which lists the dir itself and
 * selectively reads only new/grown files.
 */
export async function resolveSubagentDir(
  sessionId: string,
  cwd: string | undefined,
  host: string,
): Promise<string | null> {
  const [dir] = await sessionDataDirCandidates(sessionId, cwd, host);
  return dir ? `${dir}/subagents` : null;
}

async function readSubagentContentsViaDaemon(
  sessionId: string,
  cwd: string | undefined,
  host: string,
): Promise<Map<string, string>> {
  const { DaemonFileReader } = await import('./daemon-file-reader.js');
  const reader = new DaemonFileReader(host);

  const subDir = await resolveSubagentDir(sessionId, cwd, host);
  if (!subDir) return new Map();

  try {
    const fileMap = await reader.batchReadSubagents(subDir);
    // Convert filename → agentId
    const result = new Map<string, string>();
    for (const [filename, content] of fileMap) {
      if (!filename.startsWith('agent-') || !filename.endsWith('.jsonl')) continue;
      const agentId = filename.slice('agent-'.length, -'.jsonl'.length);
      result.set(agentId, content);
    }
    return result;
  } catch (err) {
    log.session.debug('subagent batch read via daemon failed', {
      host, sessionId,
      error: err instanceof Error ? err.message : String(err),
    });
    return new Map();
  }
}

// ── Dynamic-workflow run manifest (reload persistence) ──

/** Parsed dynamic-workflow run manifest (workflows/wf_<runId>.json). Only the
 *  fields the UI panel needs; the file has more (logs, scriptPath, result,
 *  status, totalTokens, durationMs — not surfaced; the panel derives token /
 *  duration aggregates from the per-agent entries instead). */
export interface WorkflowManifest {
  runId: string;
  workflowName?: string;
  summary?: string;          // human description (== meta.description)
  script?: string;           // the generated workflow script source
  startTime?: number;        // used only for latest-run selection
  /** Full accumulated workflow_progress[] — same format as the live event array. */
  workflowProgress: unknown[];
}

/** Filter a dir listing down to `wf_*.json` run-manifest filenames. */
function workflowManifestNames(entries: string[]): string[] {
  return entries.filter((f) => f.startsWith('wf_') && f.endsWith('.json'));
}

/** Read the latest dynamic-workflow run manifest for a session. Returns null when
 *  the session never ran a workflow. Used to reconstruct the progress panel on
 *  page reload / after the live in-memory state is gone.
 *
 *  A session that invokes the Workflow tool more than once produces one
 *  `wf_<runId>.json` PER run, so when several exist we parse each and keep the
 *  most recent by startTime (the panel shows only the latest run). */
export async function readWorkflowManifest(
  sessionId: string,
  cwd?: string,
  host?: string,
  jsonl?: SessionJsonlHint,
): Promise<WorkflowManifest | null> {
  // DAEMON-UNIFORM: local and remote both list/read through the daemon (tilde
  // paths). When cwd is known + safe, the cwd-encoded path is authoritative — do
  // NOT scan every project dir, because this is called on EVERY session mount (the
  // panel hook fetches /workflow unconditionally) and the common case is "session
  // never ran a workflow"; a full ~/.claude/projects scan per page-load is the
  // exact O(N)-syscall regression the project keeps fixing. Only fall back to a
  // find-based resolve (path only) when cwd is unknown or hashed.
  const reader = await createFileReader(host);
  const dirs = (await sessionDataDirCandidates(sessionId, cwd, host ?? '__local__', jsonl))
    .map((dir) => `${dir}/workflows`);

  for (const dir of dirs) {
    let entries: string[];
    try {
      entries = await reader.listDir(dir);
    } catch (err) {
      // A remote host that is away did not say "no workflow ran": its failure is the caller's to answer.
      if (host && host !== '__local__' && isHostAwayError(err)) throw err;
      continue;
    }
    const names = workflowManifestNames(entries);
    if (names.length === 0) continue;

    // Parse every manifest in this dir, keep the one with the latest startTime.
    let best: WorkflowManifest | null = null;
    for (const name of names) {
      const filePath = `${dir}/${name}`;
      let content: string | null;
      try {
        content = await reader.readFile(filePath);
      } catch (err) {
        if (!isByteCeilingError(err)) throw err;
        // Past the read's ceiling for good, and maybe the latest run: no panel, never an older run in its place.
        log.session.info('workflow manifest too large to show', { sessionId, host });
        return null;
      }
      if (!content) continue;
      try {
        const m = JSON.parse(content) as Record<string, unknown>;
        const wp = Array.isArray(m.workflowProgress) ? m.workflowProgress : [];
        const manifest: WorkflowManifest = {
          runId: typeof m.runId === 'string' ? m.runId : name.replace(/\.json$/, ''),
          workflowName: typeof m.workflowName === 'string' ? m.workflowName : undefined,
          summary: typeof m.summary === 'string' ? m.summary : undefined,
          script: typeof m.script === 'string' ? m.script : undefined,
          startTime: typeof m.startTime === 'number' ? m.startTime : undefined,
          workflowProgress: wp,
        };
        // Latest run wins by startTime. On a tie (or both missing startTime),
        // break deterministically by runId so the choice doesn't depend on the
        // platform's directory-iteration order (which is unspecified).
        if (!best) {
          best = manifest;
        } else {
          const dt = (manifest.startTime ?? 0) - (best.startTime ?? 0);
          if (dt > 0 || (dt === 0 && manifest.runId > best.runId)) best = manifest;
        }
      } catch (err) {
        log.session.debug('failed to parse workflow manifest', {
          sessionId, filePath,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (best) return best;
  }
  return null;
}

/** Read a single workflow subagent's transcript JSONL by agentId. Scans the
 *  nested subagents/workflows/<runId>/agent-<agentId>.jsonl layout. Returns the
 *  raw content, or null if not found.
 *
 *  First match across run dirs wins — this is correct because an agentId is
 *  globally unique (it's the `agent-<id>.jsonl` filename the CLI assigns), so a
 *  given agentId lives under exactly one wf_<runId>/ dir. We therefore don't need
 *  to know which run the panel reconstructed; there's no cross-run collision to
 *  disambiguate. */
export async function readWorkflowSubagentContent(
  sessionId: string,
  agentId: string,
  cwd?: string,
  host?: string,
  jsonl?: SessionJsonlHint,
): Promise<string | null> {
  const filename = `agent-${agentId}.jsonl`;
  const reader = await createFileReader(host);

  // DAEMON-UNIFORM: resolve `subagents/workflows` parent dirs (each holds wf_<runId>/
  // dirs) through the daemon. cwd-encoded path is authoritative when known; else
  // resolve via fs.find — same O(N)-syscall avoidance as readWorkflowManifest, no
  // caller-side fs scan.
  const parents = (await sessionDataDirCandidates(sessionId, cwd, host ?? '__local__', jsonl))
    .map((dir) => `${dir}/subagents/workflows`);

  for (const parent of parents) {
    let runDirs: string[];
    try {
      runDirs = await reader.listDir(parent);
    } catch {
      continue;
    }
    for (const runDir of runDirs) {
      if (!runDir.startsWith('wf_')) continue;
      const filePath = `${parent}/${runDir}/${filename}`;
      const content = await reader.readFile(filePath);
      if (content) return content;
    }
  }
  return null;
}
