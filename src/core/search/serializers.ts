/**
 * Walnut → hybrid-search adapter: serialize walnut entities into the library's
 * generic Doc shape. This is the ONLY layer that knows both walnut types and
 * the search core; the core never imports walnut code (boundary-tested).
 *
 * Field mapping philosophy (drives scoring — see BM25_FIELD_WEIGHTS in
 * query.ts, currently title 10x, summary 3x, note 1x, meta 2x): the title column
 * gets the human-named handle, summary gets curated prose (descriptions, gists,
 * plans), note gets the long body (task notes, conversation transcripts,
 * markdown bodies), meta gets project/tags/host. summary and note are the BODY
 * streams `bodyCoverage` scores, so putting a handle in either of them would
 * make an empty row look substantive.
 *
 * Junk filtering happens HERE (isJunkTask / isLaneSession), for the same
 * reasons the QMD sync filtered: test debris outranks real work on short
 * queries, and lane transcripts talk ABOUT every topic and shove the session
 * that did the work off the first page.
 */

import path from 'node:path';
import type { Doc } from '../../lib/hybrid-search/index.js';
import type { SessionRecord, Task } from '../types.js';
import { isLedgerJunk, isSearchArtifact } from '../task-junk.js';
import { isLaneSession } from '../session-tracker.js';
import { parseFrontmatter } from '../parse-frontmatter.js';
import { readableNoteText } from '../notes/locked-note.js';

/** Bump when any serializer changes shape: it salts every doc's content hash
 *  (via the meta field), so the next sync re-feeds everything. */
const DOC_FORMAT_VERSION = 'v1';

function toEpochMs(iso: string | undefined, fallback: number): number {
  if (!iso) return fallback;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : fallback;
}

function joinParts(parts: Array<string | undefined | null>): string {
  return parts.filter((p): p is string => Boolean(p && p.trim())).join('\n\n');
}

/** Task → Doc. Returns null for junk/test tasks (they must not enter).
 *
 *  Uses the STRICTER isLedgerJunk (probe-title heuristic included), unlike
 *  the old QMD sync which stopped at project-level rules: echo-test probes
 *  live in Inbox with no project and kept leaking into ranked results (golden
 *  junk family failed on both engines). "An exact hit must stay findable"
 *  still holds — the reference lane resolves task IDs from tasks.json, not
 *  from this index. */
export function taskToDoc(task: Task, personWords?: string, spellingFixes?: readonly string[]): Doc | null {
  if (isLedgerJunk(task)) return null;
  // A task that exists only because someone ran a search must never be indexed:
  // it is titled with the query, so it wins the 10x title field for that exact
  // query and evicts the real answer.
  if (isSearchArtifact(task)) return null;
  // A plugin's own task lives in its plugin's view, never in a general search.
  if (task.plugin_only) return null;
  const identifiers = [
    task.id,
    task.session_id,
    ...(task.session_ids ?? []),
    task.plan_session_id,
    task.exec_session_id,
    task.external_url,
  ].filter((v): v is string => Boolean(v));
  return {
    kind: 'task',
    ref: task.id,
    title: task.title ?? '',
    summary: joinParts([task.description, task.summary]),
    // His own words in the task's chat (user-asks personWordsText) say what he worked on there in
    // the words he searches with; the session transcript is indexed from its tail only. In the
    // note, not the summary: a summary says what the task delivers, and a task with none keeps its
    // full note-only credit. Last, so a new message changes only the last passages. Not in meta
    // either: the body coverage of a descriptive query is blind to meta, and with his words there
    // a task he had written in fell from 4th to 18th for a shortened name of it (2026-11-19).
    note: joinParts([task.note, task.conversation_log, personWords]),
    meta: joinParts([
      `Project: ${task.project || 'Inbox'}`,
      task.tags?.length ? `Tags: ${task.tags.join(', ')}` : undefined,
      // The right spellings of the words he mistyped (index.spellingCorrections), so a search spelled
      // right finds what he typed wrong. In meta, where they count in full for coverage like a tag.
      spellingFixes?.length ? spellingFixes.join(' ') : undefined,
      DOC_FORMAT_VERSION,
    ]),
    updatedAt: toEpochMs(task.updated_at ?? task.created_at, 0),
    identifiers: [...new Set(identifiers)],
  };
}

export interface SessionDocInput {
  session: SessionRecord;
  /** Linked task, when resolvable — enriches summary so semantic search finds
   *  sessions by task content too. */
  task?: Task;
  /** Cleaned conversation body (≤50KB, from buildIndexedContent). null/undefined
   *  = metadata-only doc. */
  body?: string | null;
  /** Commit SHAs extracted from the full history. */
  commitShas?: string[];
  /** The file names the session touched over its whole transcript (search/session-ledger.ts): its
   *  body holds only the transcript's end, so these keep an older turn's files findable. */
  fileNames?: string[];
}

/** Session → Doc. Returns null for chat-lane sessions (never indexed) and
 *  for sessions spawned by junk/probe tasks (same title heuristic as tasks —
 *  the probe SESSION leaked into results right beside the probe task). */
export function sessionToDoc(input: SessionDocInput): Doc | null {
  const { session, task } = input;
  if (isLaneSession(session)) return null;
  if (isLedgerJunk({ project: session.project, title: session.title ?? '' })) return null;
  // The session adopted for an AI search wears the query as its title too, so it
  // is the same self-pollution one layer down. The owning task carries the tag.
  if (task && (isSearchArtifact(task) || task.plugin_only)) return null;
  const identifiers = [
    session.claudeSessionId,
    ...(input.commitShas ?? session.commitShas ?? []),
  ].filter((v): v is string => Boolean(v));
  return {
    kind: 'session',
    ref: session.claudeSessionId,
    title: session.title ?? '',
    summary: joinParts([
      session.summary,
      session.description,
      session.planContent,
      task?.summary,
      task?.description,
    ]),
    note: input.body ?? '',
    meta: joinParts([
      session.project ? `Project: ${session.project}` : undefined,
      session.cwd ? `CWD: ${session.cwd}` : undefined,
      session.host ? `Host: ${session.host}` : undefined,
      DOC_FORMAT_VERSION,
    ]),
    updatedAt: toEpochMs(session.lastActiveAt ?? session.startedAt, 0),
    identifiers: [...new Set(identifiers)],
    ...(input.fileNames?.length ? { names: input.fileNames } : {}),
  };
}

/**
 * Markdown file → Doc, for the file-backed kinds: 'memory' (memory/ tree),
 * 'note' (notes vault), 'skill' (skills tree). `ref` is the absolute path —
 * the same handle the old QMD lanes exposed, and what agents Read directly.
 */
export function markdownToDoc(
  kind: 'memory' | 'note' | 'skill',
  absPath: string,
  raw: string,
  mtimeMs: number,
): Doc {
  // A locked note is searched as its stub: its text is the person's alone (docs/reference/locked-notes.md).
  const parsed = parseFrontmatter(readableNoteText(raw));
  const frontTitle = typeof parsed.data.title === 'string' ? parsed.data.title.trim() : '';
  const frontDescription =
    typeof parsed.data.description === 'string' ? parsed.data.description.trim() : '';
  const h1 = parsed.body.match(/^#\s+(.+)$/m)?.[1]?.trim();
  const tags = Array.isArray(parsed.data.tags)
    ? parsed.data.tags.filter((t): t is string => typeof t === 'string')
    : [];
  return {
    kind,
    ref: absPath,
    title: frontTitle || h1 || path.basename(absPath, '.md'),
    summary: frontDescription,
    note: parsed.body,
    meta: joinParts([
      tags.length ? `Tags: ${tags.join(', ')}` : undefined,
      DOC_FORMAT_VERSION,
    ]),
    updatedAt: mtimeMs,
  };
}
