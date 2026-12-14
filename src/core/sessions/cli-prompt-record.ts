/**
 * The prompt a Claude Code CLI really sends, which is not always the one it was launched with.
 *
 * Claude Code records a conversation's system prompt on its first request and sends that record on
 * every later request and resume "even when a later launch passes different text, until compaction"
 * (its own description of `systemPromptSnapshot`, on unless turned off; `--system-prompt-snapshot`).
 * The first request after a compaction renders the prompt of the process running then and records
 * that one. So a resume or a respawn on a rebuilt prompt (prompt-refresh.ts) changes nothing the model
 * reads until the conversation next compacts.
 *
 * The session row's appliedAppendSystemPrompt is the Walnut prompt the model reads: the base of every
 * instruction notice (instruction-notice.ts), of the stale-notice check (stale-notice.ts) and of the
 * prompt's debt (prompt-refresh.ts). It moves to a launch's prompt only where the CLI sends that one
 * (cliSendsLaunch), at a compaction the runner reads in that process's stream (place-notice.ts
 * notePlaceCompaction: the process's launch prompt, spawn-prefix.ts launchFromLiveArgs for one it adopted), or to what
 * the CLI's own record says (read at a resume from its transcript, which also mends a row an older
 * build moved too early).
 *
 * Why (2026-12-14): a session resumed three times on rebuilt prompts was recorded on Walnut's current
 * Threads rules while its CLI still sent the ones of 11-23, its last compaction. Three weeks of changes
 * were never told: each notice was judged against the rebuilt prompt, and the one that came was
 * dropped as one "the CLI does not need". It kept following a rule taken out on 11-25. 36 of the 42
 * sessions resumed on a rebuilt prompt from 12-11 to 12-14 had not compacted since.
 */
import { open } from 'node:fs/promises';
import { WALNUT_PROMPT_MARK } from './session-context.js';
import { nothingReadSinceCompaction } from './prompt-refresh.js';
import type { PromptCacheFacts } from './prompt-cache.js';
import { execHostOf } from './session-row-owner.js';
import type { SessionRecord } from '../types.js';

/** What the CLI's transcript says it sends: its record's Walnut prompt, no record since its last compaction, or not known. */
export type CliPrompt = { state: 'recorded'; prompt: string } | { state: 'none' } | { state: 'unknown' };

const CHUNK = 1 << 20;
/** How far back from the end the record is looked for: it sits by the last compaction or the last change of tools. */
export const RECORD_SCAN_MAX_BYTES = 64 << 20;
const NL = 0x0a;

/** The Walnut prompt one record row holds (a `prompt_snapshot` attachment, or the system of an `api-request-shape`), or null. */
function walnutPartOf(row: Record<string, unknown>): string | null {
  const att = row.attachment as { type?: string; systemPrompt?: unknown } | undefined;
  const system = row.type === 'attachment' && att?.type === 'prompt_snapshot' ? att.systemPrompt
    : row.type === 'api-request-shape' ? (row.shape as { system?: unknown } | undefined)?.system : undefined;
  if (!Array.isArray(system)) return null;
  for (const part of system) {
    const text = typeof part === 'string' ? part : typeof (part as { text?: unknown })?.text === 'string' ? (part as { text: string }).text : '';
    const at = text.indexOf(WALNUT_PROMPT_MARK);
    // Claude Code puts the appended prompt last in its part: from Walnut's first line to the part's end.
    if (at >= 0) return text.slice(at);
  }
  return null;
}

/** What one transcript line says, read from the end: a compaction or render point, a prompt record, or nothing of either. */
function lineSays(line: Buffer): CliPrompt | null {
  // Native scans first: only a line naming one of the row types is parsed.
  if (!line.includes('"compact_boundary"') && !line.includes('"prompt_render_point"')
    && !line.includes('"prompt_snapshot"') && !line.includes('"api-request-shape"')) return null;
  let row: Record<string, unknown>;
  try { row = JSON.parse(line.toString('utf8')) as Record<string, unknown>; } catch { return null; }
  const att = row.attachment as { type?: unknown } | undefined;
  // A compaction, and a render point after the last record (the CLI renders its launch prompt anew at its next request).
  if (row.type === 'system' && row.subtype === 'compact_boundary') return { state: 'none' };
  if (row.type === 'attachment' && att?.type === 'prompt_render_point') return { state: 'none' };
  const isRecord = row.type === 'api-request-shape' || (row.type === 'attachment' && att?.type === 'prompt_snapshot');
  if (!isRecord) return null;
  const prompt = walnutPartOf(row);
  // A record with no Walnut prompt in it: not one this module can compare.
  return prompt === null ? { state: 'unknown' } : { state: 'recorded', prompt };
}

/**
 * The prompt record of the conversation in `file` (a Claude Code transcript), from its end back to
 * its last compaction. Reads at most `maxBytes`, a chunk at a time; the line breaks are found by a
 * native scan of each new chunk only (a line held over has none). Never throws.
 */
export async function cliRecordedPrompt(file: string, maxBytes = RECORD_SCAN_MAX_BYTES): Promise<CliPrompt> {
  let fh: Awaited<ReturnType<typeof open>> | undefined;
  try {
    fh = await open(file, 'r');
    const size = (await fh.stat()).size;
    let pos = size;
    // The start of the file's latest line not yet whole, in file order: it has no line break.
    let held: Buffer[] = [];
    while (pos > 0 && size - pos < maxBytes) {
      const len = Math.min(CHUNK, pos, maxBytes - (size - pos));
      pos -= len;
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, pos);
      let end = len;
      for (let i = buf.lastIndexOf(NL, len - 1); i >= 0; i = end > 0 ? buf.lastIndexOf(NL, end - 1) : -1) {
        const says = lineSays(held.length ? Buffer.concat([buf.subarray(i + 1, end), ...held]) : buf.subarray(i + 1, end));
        if (says) return says;
        held = [];
        end = i;
      }
      held = [buf.subarray(0, end), ...held];
    }
    if (pos === 0) return lineSays(Buffer.concat(held)) ?? { state: 'none' };
    return { state: 'unknown' };
  } catch {
    return { state: 'unknown' };
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

export type ResumeRecord = Pick<SessionRecord, 'claudeSessionId' | 'appliedAppendSystemPrompt' | 'promptCache'>
  & Partial<Pick<SessionRecord, 'cwd' | 'host' | 'judge' | 'pendingResumeSessionAt'>>;

/** A row's transcript, when it is on this machine and the row's prompt is Walnut's alone (so its record can be named). */
async function localRecordOf(record: ResumeRecord): Promise<CliPrompt> {
  const local = execHostOf({ judge: record.judge, host: record.host }) === undefined;
  // A resume cut at an earlier message (--resume-session-at) leaves the file's end on an abandoned branch.
  if (!local || record.judge === 'host' || !record.cwd || record.pendingResumeSessionAt
    || !record.appliedAppendSystemPrompt?.startsWith(WALNUT_PROMPT_MARK)) return { state: 'unknown' };
  const { canonicalJsonlPath } = await import('../session-file-reader.js');
  return cliRecordedPrompt(canonicalJsonlPath(record.claudeSessionId, record.cwd));
}

/**
 * Whether a CLI launched now on this conversation sends its launch prompt (nothing recorded since
 * the last compaction: its transcript says so, else nothing was asked since the compaction), or keeps
 * the prompt it recorded: its transcript's, when that can be read, else the row's.
 */
export async function cliSendsLaunch(record: ResumeRecord, facts: PromptCacheFacts | undefined = record.promptCache): Promise<
  { sendsLaunch: true } | { sendsLaunch: false; reads: string | undefined; from: 'recorded' | 'row' }
> {
  const cli = await localRecordOf(record);
  if (cli.state === 'none') return { sendsLaunch: true };
  if (cli.state === 'recorded') return { sendsLaunch: false, reads: cli.prompt, from: 'recorded' };
  if (nothingReadSinceCompaction(facts)) return { sendsLaunch: true };
  return { sendsLaunch: false, reads: record.appliedAppendSystemPrompt ?? undefined, from: 'row' };
}
