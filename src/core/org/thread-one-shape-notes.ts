/**
 * run.json beside the copies of the one change of older threads (thread-one-shape-run.ts), and the steps
 * beside it, run.steps.jsonl: what was noted of each node since the whole file was written.
 *
 * Why (2026-12-30): a run notes each node twice, and each note wrote the whole file with every node in it.
 * 300 nodes and 0.7 MB were 600 writes, 440 MB, a run, and more with every node there is.
 *
 * - The first note of a run writes the whole file, each later one a line: the node, what stands of it, and
 *   `taken`. The end of a run writes the whole file again and takes the lines away (foldRunNotes), so an older
 *   Walnut, which reads run.json alone, misses only what a run cut short had noted since its first note.
 * - Each whole file has a mark of its own (`run`), and a line counts only over the file whose mark it repeats:
 *   not over one written before its lines were taken away, nor over one an older Walnut wrote since, which
 *   knows neither the mark nor the lines.
 * - A line cut short by a crash was never answered for, and is read as if not written. No run adds to lines
 *   another left: its first note writes the whole file.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { log } from '../../logging/index.js';
import { readJsonFile, writeJsonFile } from '../../utils/fs.js';
import { noteDiskAppend } from '../observability/disk-writes.js';

interface Notes { nodes: Record<string, unknown>; taken?: unknown }
interface Line { run: string; node: string; done: unknown; taken?: unknown }

const wholeFile = (dir: string): string => path.join(dir, 'run.json');
const linesFile = (dir: string): string => path.join(dir, 'run.steps.jsonl');
/** The folder whose whole file the run under way wrote, and its mark: only over that one is a line added. */
let begun: { dir: string; run: string; lines: boolean } | null = null;

async function linesIn(dir: string): Promise<Line[]> {
  let text: string;
  try { text = await fs.readFile(linesFile(dir), 'utf8'); } catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []; throw err; }
  // Past the last line end is a line cut short, or nothing. One before it that does not read is a damaged file: it throws, as run.json does.
  return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line);
}

/** The whole file with the lines read into it; null when there is neither. */
export async function readRunNotes<T extends Notes>(dir: string): Promise<Partial<T> | null> {
  // The lines first: a whole file written between the two holds what they said.
  const all = await linesIn(dir), whole = await readJsonFile<(Partial<T> & { run?: string }) | null>(wholeFile(dir), null, { readErrors: 'throw' });
  const lines = all.filter((l) => whole?.run !== undefined && l.run === whole.run);
  if (!lines.length) return whole;
  const notes: Notes = { ...whole, nodes: { ...whole?.nodes } };
  for (const { node, done, taken } of lines) {
    notes.nodes[node] = done;
    if (taken === undefined) delete notes.taken; else notes.taken = taken;
  }
  return notes as Partial<T>;
}

/** All of it, written whole. */
export async function writeRunNotes(dir: string, notes: Notes): Promise<void> {
  begun = null;
  const run = randomUUID();
  await writeJsonFile(wholeFile(dir), { ...notes, run }, { durable: true });
  await fs.rm(linesFile(dir), { force: true });
  begun = { dir, run, lines: false };
}

/** What `notes` now says of `node`, on the disk when this answers. */
export async function writeNodeNote(dir: string, notes: Notes, node: string): Promise<void> {
  const over = begun;
  if (over?.dir !== dir) return writeRunNotes(dir, notes);
  const line = `${JSON.stringify({ run: over.run, node, done: notes.nodes[node], ...(notes.taken === undefined ? {} : { taken: notes.taken }) } satisfies Line)}\n`;
  // Until it is whole, what stands there is not known: the next note writes the whole file.
  begun = null;
  const file = await fs.open(linesFile(dir), 'a', 0o600);
  try { await file.writeFile(line); await file.datasync(); } finally { await file.close(); }
  noteDiskAppend(linesFile(dir), Buffer.byteLength(line));
  // The first line made the file: its name is on the disk once the folder is.
  if (!over.lines) { const folder = await fs.open(dir, 'r'); try { await folder.sync(); } finally { await folder.close(); } }
  begun = { ...over, lines: true };
}

/** The end of a run, however it ended: its lines go into the whole file. They stay, and count, where that cannot be written now. */
export async function foldRunNotes(dir: string): Promise<void> {
  begun = null;
  if (homeWritesStopped()) return;
  try {
    if (!(await linesIn(dir)).length) return;
    await writeRunNotes(dir, (await readRunNotes(dir)) as Notes);
  } catch (err) {
    log.task.warn('org threads: the notes of a run stay in their steps', { error: err instanceof Error ? err.message : String(err) });
  } finally { begun = null; }
}
