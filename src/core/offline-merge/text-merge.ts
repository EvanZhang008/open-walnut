/**
 * Line-level three-way merge for a task's text fields (description, note, summary;
 * docs/plan/walnut-replica-servers-impl.md section 7). A step budget bounds the diff
 * (`maxEditLength`): a diff over it is one conflict over the whole text.
 *
 * Each side's change against the base becomes hunks `[baseStart, baseEnd) -> lines`.
 * Hunks of the two sides that touch different base lines both apply; hunks that
 * overlap (or insert at the same point) apply when they are equal and conflict when
 * not. Line endings are kept as written (each line carries its own end).
 *
 * A session's note has no time to say which side is newer, so a conflict in it keeps both (`keepBothOffLoop`):
 * the same merge, and in a conflicting region the lines the replica wrote, then the ones the Mac wrote. A line
 * neither side touched stands once, and one a side took away stays away, as in a clean merge.
 *
 * The drain merges OFF the server's event loop (`mergeTextOffLoop`): a diff of a long
 * text rewritten on both sides takes seconds (12,000 lines: about 14 s per diff), and
 * the drain runs inside the task store's write lock. A worker thread runs it with a
 * deadline (TEXT_MERGE_DEADLINE_MS); one that runs over is the over-budget row: one
 * conflict over the whole text, the newer side kept (task-fields.ts). Short texts merge
 * inline (a few ms at most).
 */

import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { trackWorker } from '../../lib/worker-census.js';
import { diffArrays } from 'diff';

/** Edit steps one side's diff may take; beyond it the whole text is one conflict. */
export const TEXT_MERGE_MAX_EDITS = 50_000;
/** How long a merge off the loop may take; over it the merge is over budget (newer side kept). */
export const TEXT_MERGE_DEADLINE_MS = 2_000;
/** Below this many characters (the three texts together) a merge runs inline. */
export const TEXT_MERGE_INLINE_MAX = 8_000;

export type TextMergeResult =
  | { clean: true; text: string }
  | { clean: false; conflicts: number; overBudget: boolean; timedOut?: true };

/**
 * The merge, self-contained: its only free names are its parameters, so the worker
 * runs this very function (its source, `toString()`) with the diff library it loads.
 */
function textMergeCore(diff: typeof diffArrays, maxEdits: number, keepBoth: boolean): (base: string, mac: string, replica: string) => TextMergeResult {
  type Hunk = { start: number; end: number; lines: string[] };

  /** Split keeping each line's own end ("\n" or "\r\n"); the last line may have none. */
  function splitLines(text: string): string[] {
    if (!text) return [];
    const out: string[] = [];
    let at = 0;
    for (;;) {
      const nl = text.indexOf('\n', at);
      if (nl === -1) { if (at < text.length) out.push(text.slice(at)); break; }
      out.push(text.slice(at, nl + 1));
      at = nl + 1;
    }
    return out;
  }

  function hunks(base: string[], other: string[]): Hunk[] | null {
    const changes = diff(base, other, { maxEditLength: maxEdits });
    if (!changes) return null;
    const out: Hunk[] = [];
    let pos = 0;
    let cur: Hunk | null = null;
    for (const c of changes) {
      const n = c.count ?? c.value.length;
      if (!c.added && !c.removed) {
        if (cur) { out.push(cur); cur = null; }
        pos += n;
        continue;
      }
      cur ??= { start: pos, end: pos, lines: [] };
      if (c.removed) { cur.end += n; pos += n; } else cur.lines.push(...c.value);
    }
    if (cur) out.push(cur);
    // As many lines as before: each took the place of one, so a neighbour of the line both changed is no part of the conflict.
    return keepBoth ? out.flatMap((h) => (h.lines.length === h.end - h.start ? h.lines.map((l, i) => ({ start: h.start + i, end: h.start + i + 1, lines: [l] })) : [h])) : out;
  }

  /**
   * The replica's edit is in the Mac's text already (a record delivered again): its lines are there, in its
   * order, and the ones it took away are not. Blank lines and rules stand anywhere, so they are judged only
   * where the edit changed nothing else.
   */
  function holdsEdit(base: string, mac: string, replica: string): boolean {
    const linesOf = (t: string): string[] => splitLines(t).map((l) => l.trimEnd());
    const count = (lines: string[]): Map<string, number> => {
      const n = new Map<string, number>();
      for (const l of lines) n.set(l, (n.get(l) ?? 0) + 1);
      return n;
    };
    const m = linesOf(mac);
    const r = linesOf(replica);
    const inBase = count(linesOf(base));
    const inMac = count(m);
    const inReplica = count(r);
    const worded = (l: string): boolean => /[^\s\p{P}]/u.test(l);
    const judged = sameLines(linesOf(base).filter(worded), r.filter(worded)) ? () => true : worded;
    for (const l of new Set([...inBase.keys(), ...inReplica.keys()])) {
      if (!judged(l)) continue;
      const [was, now, here] = [inBase, inReplica, inMac].map((c) => c.get(l) ?? 0);
      if (now > was ? here < now : now < was && here > now) return false;
    }
    // The order of the lines it added; of all of them when it added none (it moved some).
    const added = r.filter((l) => judged(l) && inReplica.get(l)! > (inBase.get(l) ?? 0));
    let at = 0;
    return (added.length ? added : r.filter((l) => judged(l) && inMac.has(l))).every((l) => {
      while (at < m.length && m[at] !== l) at++;
      return at++ < m.length;
    });
  }

  /** What both sides wrote in one region: the replica's lines, then the Mac's that are not among them. */
  function bothOf(mac: Hunk[], replica: Hunk[]): string[] {
    const theirs = replica.flatMap((h) => h.lines);
    const there = new Set(theirs.map((l) => l.trim()));
    const more = mac.flatMap((h) => h.lines).filter((l) => !l.trim() || !there.has(l.trim()));
    return [...theirs, ...(more.some((l) => l.trim()) ? more : [])];
  }

  const sameLines = (a: string[], b: string[]): boolean => a.length === b.length && a.every((l, i) => l === b[i]);

  /** `lines` ends with `tail`, a missing final newline aside. */
  const endsWithLines = (lines: string[], tail: string[]): boolean =>
    sameLines(lines.slice(-tail.length).map((l) => l.trimEnd()), tail.map((l) => l.trimEnd()));

  /** The pieces as one text: a last line without its newline (it ended its side's text) gets one when more follows. */
  function joinLines(lines: string[], newline: string): string {
    return lines.map((l, i) => (i < lines.length - 1 && !l.endsWith('\n') ? l + newline : l)).join('');
  }

  /** merge3(base, mac, replica): the clean result, or how many regions conflict. */
  function mergeText(base: string, mac: string, replica: string): TextMergeResult {
    if (mac === replica) return { clean: true, text: mac };
    if (mac === base) return { clean: true, text: replica };
    if (replica === base) return { clean: true, text: mac };
    if (keepBoth && holdsEdit(base, mac, replica)) return { clean: true, text: mac };
    const newline = base.includes('\r\n') ? '\r\n' : '\n';
    // Only a missing final newline is no other line where both are kept: it would come back beside itself.
    const lines = (t: string): string[] => splitLines(keepBoth && t && !t.endsWith('\n') ? t + newline : t);
    const b = lines(base);
    const ha = hunks(b, lines(mac));
    const hb = hunks(b, lines(replica));
    if (!ha || !hb) return { clean: false, conflicts: 1, overBudget: true };
    const out: string[] = [];
    let pos = 0;
    let i = 0;
    let j = 0;
    let conflicts = 0;
    const overlaps = (x: Hunk, y: Hunk): boolean =>
      (x.start < y.end && y.start < x.end) || x.start === y.start || (x.start === x.end && x.start > y.start && x.start < y.end) || (y.start === y.end && y.start > x.start && y.start < x.end);
    while (i < ha.length || j < hb.length) {
      const x = ha[i];
      const y = hb[j];
      if (x && y && overlaps(x, y)) {
        // Grow the region while further hunks of either side overlap it.
        const start = Math.min(x.start, y.start);
        let end = Math.max(x.end, y.end);
        const ga: Hunk[] = [x];
        const gb: Hunk[] = [y];
        i++; j++;
        for (;;) {
          if (i < ha.length && ha[i].start < end) { end = Math.max(end, ha[i].end); ga.push(ha[i++]); continue; }
          if (j < hb.length && hb[j].start < end) { end = Math.max(end, hb[j].end); gb.push(hb[j++]); continue; }
          break;
        }
        const side = (g: Hunk[]): string[] => {
          const lines: string[] = [];
          let p = start;
          for (const h of g) { lines.push(...b.slice(p, h.start), ...h.lines); p = h.end; }
          lines.push(...b.slice(p, end));
          return lines;
        };
        const la = side(ga);
        const lb = side(gb);
        out.push(...b.slice(pos, start));
        if (sameLines(la, lb)) out.push(...la); else if (keepBoth) out.push(...bothOf(ga, gb)); else conflicts++;
        pos = end;
        continue;
      }
      const fromMac = !y || (!!x && x.start <= y.start);
      const take: Hunk = fromMac ? ha[i++] : hb[j++];
      // Lines the other side added right after these, which this side ends with too (both added them, or the
      // Mac has them from this very record, delivered again): once.
      const next = fromMac ? hb[j] : ha[i];
      if (next && next.start === take.end && next.end === take.end && endsWithLines(take.lines, next.lines)) {
        if (fromMac) j++; else i++;
      }
      out.push(...b.slice(pos, take.start), ...take.lines);
      pos = take.end;
    }
    if (conflicts) return { clean: false, conflicts, overBudget: false };
    out.push(...b.slice(pos));
    const text = joinLines(out, newline);
    if (!keepBoth) return { clean: true, text };
    const ends = (replica.endsWith('\n') !== base.endsWith('\n') ? replica : mac).endsWith('\n');
    return { clean: true, text: ends ? text : text.replace(/\r?\n$/, '') };
  }
  return mergeText;
}

const mergeInline = textMergeCore(diffArrays, TEXT_MERGE_MAX_EDITS, false);
const keepBothInline = textMergeCore(diffArrays, TEXT_MERGE_MAX_EDITS, true);

/** merge3(base, mac, replica) on the calling thread: the clean result, or how many regions conflict. */
export function mergeText(base: string, mac: string, replica: string): TextMergeResult {
  return mergeInline(base, mac, replica);
}

/** The helper a name-keeping loader (tsx, esbuild keepNames) makes a named inner function call. */
const NAME_HELPER = "function __name(target, value) { return Object.defineProperty(target, 'name', { value: value, configurable: true }); }";

const WORKER_SOURCE = `${NAME_HELPER}
const { parentPort, workerData } = require('node:worker_threads');
const { diffArrays } = require(workerData.diffPath);
const merge = (${textMergeCore.toString()})(diffArrays, workerData.maxEdits, workerData.keepBoth);
parentPort.postMessage(merge(workerData.base, workerData.mac, workerData.replica));
`;

let diffPath: string | undefined;

/** The deadline's answer: as a merge over its step budget (task-fields.ts keeps the newer side and lists one conflict). */
const TIMED_OUT: TextMergeResult = { clean: false, conflicts: 1, overBudget: true, timedOut: true };

/**
 * merge3 off the event loop: a worker thread with a deadline (over it: TIMED_OUT, and
 * the worker is stopped). The trivial cases and short texts answer inline.
 */
export function mergeTextOffLoop(base: string, mac: string, replica: string, deadlineMs = TEXT_MERGE_DEADLINE_MS): Promise<TextMergeResult> {
  return offLoop(base, mac, replica, deadlineMs, false);
}

/** The merge that keeps both sides' lines where they conflict (top of this file), off the event loop; null when it ran over its budget. */
export async function keepBothOffLoop(base: string, mac: string, replica: string, deadlineMs = TEXT_MERGE_DEADLINE_MS): Promise<string | null> {
  const r = await offLoop(base, mac, replica, deadlineMs, true);
  return r.clean ? r.text : null;
}

async function offLoop(base: string, mac: string, replica: string, deadlineMs: number, keepBoth: boolean): Promise<TextMergeResult> {
  if (mac === replica || mac === base || replica === base || base.length + mac.length + replica.length <= TEXT_MERGE_INLINE_MAX) {
    return (keepBoth ? keepBothInline : mergeInline)(base, mac, replica);
  }
  diffPath ??= createRequire(import.meta.url).resolve('diff');
  const worker = trackWorker('text-merge', new Worker(WORKER_SOURCE, { eval: true, workerData: { diffPath, maxEdits: TEXT_MERGE_MAX_EDITS, keepBoth, base, mac, replica } }));
  return new Promise<TextMergeResult>((resolve, reject) => {
    let done = false;
    const finish = (fn: () => void): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void worker.terminate().catch(() => undefined);
      fn();
    };
    const timer = setTimeout(() => finish(() => resolve(TIMED_OUT)), deadlineMs);
    worker.once('message', (r: TextMergeResult) => finish(() => resolve(r)));
    worker.once('error', (err) => finish(() => reject(err)));
    worker.once('exit', (code) => finish(() => reject(new Error(`the text merge worker exited (${code}) without an answer`))));
  });
}
