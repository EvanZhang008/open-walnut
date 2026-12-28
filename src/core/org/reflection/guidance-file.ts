/**
 * A node's team guidance on disk, read here only: the node writes the file itself (nightly.ts asks it to), and the
 * sessions it manages read the lines in the `team-guidance` hint (team-guidance-hint.ts).
 *   <node folder>/guidance.md           "- <rule>", one line a lesson; an older line may end "  (from <task>, <date>)"
 *   <node folder>/guidance-more.md      lessons an older release found no room for, which the hint still shows
 *   <node folder>/guidance-left-out.md  every line a rewrite took out, word for word (keepLeftOut)
 * The node folder is `WALNUT_HOME/artifacts/nodes/<nodeTaskId>/` (or the project's), plain Markdown he can edit.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { nodeArtifactsDir } from '../../artifacts/paths.js';
import { fileStamp, sameStamp, stampSettled, type FileStamp } from '../../file-stamp.js';

export const guidanceFileOf = (nodeId: string): string => path.join(nodeArtifactsDir(nodeId), 'guidance.md');
export const waitingFileOf = (nodeId: string): string => path.join(nodeArtifactsDir(nodeId), 'guidance-more.md');
export const leftOutFileOf = (nodeId: string): string => path.join(nodeArtifactsDir(nodeId), 'guidance-left-out.md');

export interface GuidanceLine { text: string; from?: string; date?: string }

const LINE_RE = /^- (.+?)(?:\s{2}\(from (.+), (\d{4}-\d{2}-\d{2})\))?\s*$/;

/** The guidance lines of a guidance.md text: every "- " line, its source note split off. Pure. */
export function parseGuidance(text: string): GuidanceLine[] {
  const out: GuidanceLine[] = [];
  for (const raw of text.split('\n')) {
    const m = LINE_RE.exec(raw.trimEnd());
    if (!m) continue;
    out.push({ text: m[1].trim(), ...(m[2] ? { from: m[2], date: m[3] } : {}) });
  }
  return out;
}

export async function readGuidance(nodeId: string): Promise<GuidanceLine[]> {
  return parseGuidance(await fsp.readFile(guidanceFileOf(nodeId), 'utf-8').catch(() => ''));
}

/** How many leads' guidance texts readGuidanceKept keeps: the one read longest ago goes first. */
export const GUIDANCE_TEXTS_KEPT = 64;
/**
 * A guidance file larger than this is read every time, never kept: a person may paste a long text into
 * it. The kept texts so hold at most
 * GUIDANCE_TEXTS_KEPT x this many bytes on disk (about twice that as strings).
 */
export const GUIDANCE_TEXT_KEPT_MAX_BYTES = 64 * 1024;
/** Each file's text as read, under the stamp taken before the read (file-stamp.ts). */
const guidanceTextCache = new Map<string, { stamp: FileStamp; text: string }>();

/** Forget every kept guidance text (tests only). */
export function _resetGuidanceTextsForTest(): void {
  guidanceTextCache.clear();
}

/**
 * readGuidance for the team-guidance hint a send shows (team-guidance-hint.ts), and only for it: the
 * file's text is kept while the file is the same file, unchanged (file-stamp.ts), so a warm send stats
 * it and reads nothing; an edit, a replace or a delete is seen by the next read. Before, the hint opened the file
 * on every send, which on NFS also revalidates its attributes; a path stat may be answered from NFS's
 * attribute cache, so an edit made on another machine can show up to about 60 s late, and on sshfs a
 * same-size in-place edit that keeps the mtime is not seen until the next real edit (file-stamp.ts).
 */
export async function readGuidanceKept(nodeId: string): Promise<GuidanceLine[]> {
  return parseGuidance(await readTextKept(guidanceFileOf(nodeId)) ?? '');
}

/** One file of a node's guidance for the hint, its text kept as readGuidanceKept says; null when it cannot be read. */
export async function readTextKept(file: string): Promise<string | null> {
  const readAt = Date.now();
  const stamp = await fileStamp(file);
  const kept = guidanceTextCache.get(file);
  guidanceTextCache.delete(file);
  if (stamp === null) return null;
  if (kept && sameStamp(kept.stamp, stamp)) {
    guidanceTextCache.set(file, kept);
    return kept.text;
  }
  const text = await fsp.readFile(file, 'utf-8').catch(() => null);
  if (text === null) return null;
  if (stamp !== 'unreadable' && Buffer.byteLength(text, 'utf8') <= GUIDANCE_TEXT_KEPT_MAX_BYTES && stampSettled(stamp, readAt)) {
    guidanceTextCache.set(file, { stamp, text });
    for (const old of guidanceTextCache.keys()) {
      if (guidanceTextCache.size <= GUIDANCE_TEXTS_KEPT) break;
      guidanceTextCache.delete(old);
    }
  }
  return text;
}

const WAITING_HEAD = '## New lessons, waiting for a place in guidance.md';
const ASIDE_HEAD = '## Taken out of guidance.md by a rewrite, kept word for word';
/** A rule the node dropped on purpose, as an older release had it marked. */
const DROPPED_RE = /[(\uff08]\s*dropped on purpose\b.*[)\uff09]\s*[.\u3002]?$/i;

/** The waiting lessons of guidance-more.md, newest first; what a rewrite took out is no lesson for a session. Pure. */
export function parseWaiting(text: string): string[] {
  const from = text.indexOf(WAITING_HEAD);
  if (from < 0) return [];
  const to = text.indexOf(ASIDE_HEAD, from);
  return parseGuidance(text.slice(from, to < 0 ? undefined : to)).map((l) => l.text).filter((l) => !DROPPED_RE.test(l));
}

/** The waiting lessons for the hint a send shows, read from the kept text while the file is unchanged. */
export const readWaitingKept = async (nodeId: string): Promise<string[]> => parseWaiting(await readTextKept(waitingFileOf(nodeId)) ?? '');

const plain = (t: string): string => t.replace(/\s+/g, ' ').trim();
/** The lines of `before` that `after` holds no more, whitespace aside. Pure. */
export function linesGone(before: readonly string[], after: readonly string[]): string[] {
  const now = new Set(after.map(plain));
  return [...new Set(before.map(plain))].filter((l) => l && !now.has(l));
}

/** Keep `lines`, taken out of the guidance by a rewrite, word for word beside it. */
export async function keepLeftOut(nodeId: string, lines: readonly string[], date: string): Promise<void> {
  if (!lines.length) return;
  const file = leftOutFileOf(nodeId);
  const kept = await fsp.readFile(file, 'utf-8').catch((err: NodeJS.ErrnoException) => { if (err.code === 'ENOENT') return ''; throw err; });
  // A night tried again keeps nothing twice.
  const fresh = lines.filter((l) => !kept.includes(`\n- ${l}\n`));
  if (!fresh.length) return;
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.appendFile(file, `${!kept ? '# Lines taken out of guidance.md, word for word\n' : ''}\n## ${date}\n${fresh.map((l) => `- ${l}`).join('\n')}\n`);
}
