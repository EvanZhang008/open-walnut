/**
 * Per-field merge of one queued task write (docs/plan/walnut-replica-servers-impl.md
 * section 7). Pure and deterministic: the drain resolves every field of a record first,
 * then applies ONE patch (fields one at a time pass invalid states validation refuses).
 *
 *   Mac value == value         nothing (idempotent); a later write only moves field_at to its time
 *   Mac value == base          take the replica's value
 *   base 'unknown'             the replica's value only when field_at(Mac) < shifted at;
 *                              listed only when the Mac's value is kept
 *   text (description, note, summary): merge3(base, mac, value); clean applies; a
 *                              conflict takes the newer side, the other goes to the log
 *   note                       merged as its two parts (note-sections.ts splitNote): the
 *                              sections and the kept entries each merge3; a part that
 *                              conflicts takes the newer side's part, the other part its
 *                              merge. A write that is not a person's (`keepEntries`) sets the
 *                              sections when it carries no kept entries header, and never
 *                              takes out an entry line the Mac holds.
 *   tags                       a set: what each side added and took out both stands
 *   else, scalar               newer by time wins (shifted at vs field_at(Mac))
 *
 * `(project, group_id)` is ONE compound field; a resolved pair the Mac would refuse
 * (a folder of another project) keeps the Mac's pair and is listed.
 */

import { fieldTimeOf, sameFieldValue, sameTaskFieldValue } from '../task-field-times.js';
import { projectOrInbox } from '../inbox-project.js';
import { mergeText, mergeTextOffLoop, type TextMergeResult } from './text-merge.js';
import { QUEUEABLE_TASK_FIELDS } from '../../providers/offline-host-core.js';
import { joinNote, splitNote } from '../note-sections.js';
import { isCompanionTaskField } from './companion-task-fields.js';

export const TEXT_TASK_FIELDS = new Set(['description', 'note', 'summary']);
export const UNKNOWN_BASE = 'unknown';
const PAIR = 'project+group_id';

/**
 * One field of a queued write. `at` (host clock, ms) is the field's own write time when a
 * coalesced record folded several writes: each field is judged by when IT was written,
 * never by the record's latest write (offline-journal-core.ts coalesceInto).
 */
export interface FieldWrite {
  base: unknown; value: unknown; at?: number
  /**
   * A `note` write by anyone but the person editing the note (a session, a trigger, a plugin job:
   * apply-fields.ts sets it from the record's actor, it is never read off the wire). Online such a
   * replace sets the sections and leaves the kept entries (task_note_write sends keep_entries;
   * task-manager.ts updateNote). Away, a host from before 2026-12-16 queued the bare text, and the
   * Mac's row took it whole: the entries were gone and nobody was told.
   */
  keepEntries?: boolean
}

/** The Mac's task as the merge reads it. */
export interface MacTask {
  [field: string]: unknown;
  field_at?: Record<string, string>;
  updated_at?: string;
  created_at?: string;
}

export type ConflictWhy = 'both-changed' | 'text-conflict' | 'base-unknown' | 'invalid-pair';

/** A field both sides changed to different values: what each side had and what was kept. */
export interface FieldConflict {
  field: string;
  base: unknown;
  mac: unknown;
  replica: unknown;
  kept: 'mac' | 'replica';
  why: ConflictWhy;
  macAt: number;
  replicaAt: number;
  overBudget?: boolean;
}

/** A note's merge: its sections and its kept entries, each merged three-way on its own. */
export interface NoteMerge { managed: TextMergeResult; entries: TextMergeResult }

/** Text merges made before the lock (premergeTexts), by field, with the texts they merged (`note`: by its parts). */
export type TextMerges = Record<string, { base: string; mac: string; replica: string; result: TextMergeResult; note?: NoteMerge }>;

export interface Resolution {
  /** Text fields whose merge was not made beforehand (the Mac's text moved since): resolve again. */
  staleText?: string[];
  /** The one patch to apply (empty: nothing to do). */
  patch: Record<string, unknown>;
  /** field_at for every field the patch changes: the write's shifted time (a clean text merge: the later of it and the Mac's). */
  fieldTimes: Record<string, number>;
  conflicts: FieldConflict[];
}

export interface ResolveInput {
  mac: MacTask;
  fields: Record<string, FieldWrite>;
  /** The record's time on this server's clock. */
  at: number;
  /** Host clock offset (ms to add to a host time): shifts a field's own `at`. */
  offset?: number;
  /** Would the Mac accept this pair (folder exists and belongs to the project)? */
  pairValid?: (project: string, groupId: string) => boolean;
  /**
   * The text merges made off the loop before the lock. Given, a merge never runs here: a
   * text field it lacks (the Mac's text moved since) is named in `staleText` and left
   * out of the patch. Absent, a merge runs inline (tests, short texts).
   */
  textMerges?: TextMerges;
}

/** Fields a host may queue (the task-outbox whitelist plus phase, parent_task_id, pinned, focus_tier). */
const QUEUEABLE = new Set<string>(QUEUEABLE_TASK_FIELDS);

/**
 * The fields of a write that cannot be queued; a write naming any of them is refused whole.
 * `companion`: the write is the cloud companion's (its journal, its live op), which may also carry
 * the fields only it writes (companion-task-fields.ts); a host's journal never does.
 */
export function unqueueableFields(fields: Record<string, unknown>, opts: { companion?: boolean } = {}): string[] {
  return Object.keys(fields).filter((f) => !QUEUEABLE.has(f) && !(opts.companion && isCompanionTaskField(f)));
}

const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
/** A project as the pair compares it: '' (a replica or row from before the Inbox was a project) is `Inbox`. */
const projectOf = (v: unknown): string => projectOrInbox(str(v));
const isUnknown = (v: unknown): boolean => v === UNKNOWN_BASE;

/**
 * A `keepEntries` note write as a host that knows the rule queues it (replica/away-writes.ts): its
 * text carries no kept entries header, so it sets the sections, and the kept entries are the ones
 * its writer saw (its base), or the Mac's own when the base is unknown. A text with the header says
 * what the entries are itself. Pure; every other write comes back as it is.
 */
export function noteWriteKeepingEntries(w: FieldWrite, mac: unknown): FieldWrite {
  // No text at all (null: a row that held no note) clears the sections as an empty text does.
  if (!w.keepEntries || (typeof w.value !== 'string' && w.value !== null && w.value !== undefined)) return w;
  const next = splitNote(str(w.value));
  if (next.header) return w;
  const seen = splitNote(str(isUnknown(w.base) ? mac : w.base)).entries;
  return seen ? { ...w, value: joinNote(next.managed, seen) } : w;
}

/**
 * A `keepEntries` write never takes an entry line out of the Mac's note. Away, the host refuses a
 * replace that would (it waits for the Mac, which keeps the lines first); what still arrives is an
 * older host's write, one whose sections quote the header line, or two appends at the same end that
 * the merge reads as a conflict. The Mac's entries stay as they are, word for word and in order, and
 * the write's own entries follow them whole: each of its entries (from one `### ` heading to the next)
 * that holds a line the Mac lacks, as written, also where it repeats a line the Mac holds. 2026-12-16
 * review: such a write took the entries with no conflict listed. Pure; `text` comes back as it is
 * when it holds every line.
 */
export function withMacEntries(text: string, mac: string): string {
  const have = splitNote(mac).entries;
  if (!have) return text;
  const got = splitNote(text);
  const said = new Set(got.entries.split('\n').map((l) => l.trim()));
  if (have.split('\n').every((l) => !l.trim() || said.has(l.trim()))) return text;
  const held = new Set(have.split('\n').map((l) => l.trim()));
  const extra = got.entries.split(/\n(?=### )/).map((e) => e.replace(/^\s*\n/, '').trimEnd())
    .filter((e) => e.split('\n').some((l) => l.trim() && !held.has(l.trim())));
  return joinNote(got.managed, [have, ...extra].join('\n\n'));
}

/**
 * The three texts of a note merge, part by part; null when none of them holds kept entries (the
 * note then merges as any text does, byte for byte as before the parts existed).
 */
function noteParts(base: string, mac: string, replica: string): { managed: [string, string, string]; entries: [string, string, string] } | null {
  const b = splitNote(base); const m = splitNote(mac); const r = splitNote(replica);
  if (!b.header && !m.header && !r.header) return null;
  return { managed: [b.managed, m.managed, r.managed], entries: [b.entries, m.entries, r.entries] };
}

/** One result for a note's two merges: clean only when both are (the log and the letter read it). */
function noteMergeResult(parts: NoteMerge): TextMergeResult {
  if (parts.managed.clean && parts.entries.clean) return { clean: true, text: joinNote(parts.managed.text, parts.entries.text) };
  const bad = [parts.managed, parts.entries].filter((p): p is Extract<TextMergeResult, { clean: false }> => !p.clean);
  return { clean: false, conflicts: bad.reduce((n, p) => n + p.conflicts, 0), overBudget: bad.some((p) => p.overBudget) };
}

/**
 * The note two sides both changed, when it holds kept entries. An append changes only the entries
 * and a replace by an agent or a summary only the sections, so the two never meet: each part merges
 * on its own, and a part that conflicts takes the newer side's part while the other part keeps its
 * merge (one conflict is listed). Until 2026-12-16 the whole text was one merge: the Mac's first
 * kept entry and a replace that changed the note's last line conflicted, and the newer replace took
 * the entry with it.
 */
function resolveNote(
  parts: NoteMerge, mac: string, replica: string, macAt: number, at: number,
  conflict: (kept: 'mac' | 'replica', why: ConflictWhy, extra?: Partial<FieldConflict>) => void,
): { take?: unknown } | null {
  const newer = macAt < at ? 'replica' : 'mac';
  const m = splitNote(mac); const r = splitNote(replica);
  const side = newer === 'mac' ? m : r;
  const managed = parts.managed.clean ? parts.managed.text : side.managed;
  const entries = parts.entries.clean ? parts.entries.text : side.entries;
  const merged = noteMergeResult(parts);
  if (!merged.clean) conflict(newer, 'text-conflict', { overBudget: merged.overBudget });
  // A side's own text as it stands (its spacing too) when the merge says the same as that side.
  const text = joinNote(managed, entries);
  const got = splitNote(text);
  const says = (x: { managed: string; entries: string }): boolean => x.managed === got.managed && x.entries === got.entries;
  if (says(m)) return null;
  return { take: says(r) ? replica : text };
}

const listOf = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

/** Tags are a set: what each side added and took out since the base both stands, so two sides never conflict. */
function mergeTags(base: readonly string[], mac: readonly string[], replica: readonly string[]): string[] {
  const gone = new Set(base.filter((t) => !replica.includes(t)));
  return [...new Set([...mac.filter((t) => !gone.has(t)), ...replica.filter((t) => !base.includes(t))])];
}

/** One field (or the compound pair) by the section 7 table. */
function resolveOne(
  field: string, mac: unknown, w: FieldWrite, macAt: number, at: number, out: Resolution, texts?: TextMerges,
): { take?: unknown; at?: number; bump?: true } | null {
  // Already the value: nothing to write. A write made later than the Mac's still moves the
  // field's time to it, or a third write between the two would win in one drain order only.
  if (sameTaskFieldValue(field, mac, w.value)) return at > macAt ? { bump: true, at } : null;
  const conflict = (kept: 'mac' | 'replica', why: ConflictWhy, extra: Partial<FieldConflict> = {}): void => {
    out.conflicts.push({ field, base: w.base, mac, replica: w.value, kept, why, macAt, replicaAt: at, ...extra });
  };
  if (isUnknown(w.base)) {
    // Never a merge3 without a base: the newer write wins. Only a Mac value kept over the
    // away write is listed: an away write that wins over an older Mac value is the
    // ordinary case (a copy that lacked the field), and listing it lettered every park.
    if (macAt < at) return { take: w.value };
    conflict('mac', 'base-unknown');
    return null;
  }
  // The Mac's value is the one the writer saw: it did not change it, so the write is the
  // only change, stamped at its own time (never the Mac's, or drain order would matter).
  if (sameTaskFieldValue(field, mac, w.base)) return { take: w.value, at };
  if (field === 'tags') return { take: mergeTags(listOf(w.base), listOf(mac), listOf(w.value)) };
  if (TEXT_TASK_FIELDS.has(field)) {
    const made = texts?.[field];
    const fresh = made && made.base === str(w.base) && made.mac === str(mac) && made.replica === str(w.value);
    if (texts && !fresh) { (out.staleText ??= []).push(field); return null; }
    const p = field === 'note' ? noteParts(str(w.base), str(mac), str(w.value)) : null;
    if (p) {
      const parts: NoteMerge = (fresh ? made?.note : undefined) ?? { managed: mergeText(...p.managed), entries: mergeText(...p.entries) };
      return resolveNote(parts, str(mac), str(w.value), macAt, at, conflict);
    }
    const merged = fresh ? made.result : mergeText(str(w.base), str(mac), str(w.value));
    if (merged.clean) return sameFieldValue(merged.text, mac) ? null : { take: merged.text };
    // Over budget (the diff gave up, or the worker hit its deadline) is one conflict over the
    // whole text: the newer side, by the times alone (section 6), whatever the machine's speed.
    if (macAt < at) { conflict('replica', 'text-conflict', { overBudget: merged.overBudget }); return { take: w.value }; }
    conflict('mac', 'text-conflict', { overBudget: merged.overBudget });
    return null;
  }
  // Ties go to the Mac: deterministic, and the Mac's value is the one already shown.
  if (macAt < at) { conflict('replica', 'both-changed'); return { take: w.value }; }
  conflict('mac', 'both-changed');
  return null;
}

/** The compound (project, group_id) write, with an absent half standing for "unchanged". */
function pairWrite(mac: MacTask, fields: Record<string, FieldWrite>, pairValid?: ResolveInput['pairValid']): FieldWrite {
  const p = fields.project;
  const g = fields.group_id;
  const macP = projectOf(mac.project);
  const macG = str(mac.group_id);
  const baseP = p ? p.base : macP;
  const baseG = g ? g.base : macG;
  const valueP = p ? projectOf(p.value) : macP;
  // A move to another project keeps the folder only when it belongs there.
  const valueG = g ? str(g.value) : (pairValid && valueP !== macP && !pairValid(valueP, macG) ? '' : macG);
  const base = isUnknown(baseP) || isUnknown(baseG) ? UNKNOWN_BASE : { project: projectOf(baseP), group_id: str(baseG) };
  return { base, value: { project: valueP, group_id: valueG } };
}

/**
 * The text merges a record needs against `mac`, made off the event loop (text-merge.ts
 * mergeTextOffLoop): only a field whose base is known and that both sides changed.
 */
export async function premergeTexts(mac: MacTask, fields: Record<string, FieldWrite>): Promise<TextMerges> {
  const out: TextMerges = {};
  for (const field of Object.keys(fields)) {
    const w = field === 'note' && fields[field] ? noteWriteKeepingEntries(fields[field], mac[field]) : fields[field];
    if (!TEXT_TASK_FIELDS.has(field) || !w || isUnknown(w.base)) continue;
    const base = str(w.base);
    const m = str(mac[field]);
    const replica = str(w.value);
    const p = field === 'note' ? noteParts(base, m, replica) : null;
    if (p) {
      const [managed, entries] = await Promise.all([mergeTextOffLoop(...p.managed), mergeTextOffLoop(...p.entries)]);
      const note: NoteMerge = { managed, entries };
      out[field] = { base, mac: m, replica, result: noteMergeResult(note), note };
      continue;
    }
    out[field] = { base, mac: m, replica, result: await mergeTextOffLoop(base, m, replica) };
  }
  return out;
}

/** Resolve every field of one record into one patch plus the conflicts it lists. */
export function resolveTaskFields(input: ResolveInput): Resolution {
  const out: Resolution = { patch: {}, fieldTimes: {}, conflicts: [] };
  const { mac, fields } = input;
  // A field's own time (a folded record), else the record's.
  const timeOf = (w: FieldWrite | undefined): number => (
    w && typeof w.at === 'number' && Number.isFinite(w.at) ? w.at + (input.offset ?? 0) : input.at
  );
  for (const field of Object.keys(fields).sort()) {
    if (field === 'project' || field === 'group_id') continue;
    const at = timeOf(fields[field]);
    const stamp = (f: string, macAt: number): void => { out.fieldTimes[f] = Math.max(at, macAt); };
    const macAt = fieldTimeOf(mac as never, field);
    const w = field === 'note' ? noteWriteKeepingEntries(fields[field], mac[field]) : fields[field];
    const r = resolveOne(field, mac[field], w, macAt, at, out, input.textMerges);
    // The Mac's kept entries stay under a write that is not a person's, whichever row above took it.
    if (r && !r.bump && field === 'note' && w.keepEntries && 'take' in r && (typeof r.take === 'string' || r.take === null || r.take === undefined)) {
      const kept = withMacEntries(str(r.take), str(mac[field]));
      if (kept !== str(r.take)) r.take = kept;
      if (sameFieldValue(r.take, mac[field])) continue;
    }
    if (r?.bump) out.fieldTimes[field] = r.at!;
    else if (r) { out.patch[field] = r.take; if (r.at !== undefined) out.fieldTimes[field] = r.at; else stamp(field, macAt); }
  }
  if (fields.project || fields.group_id) {
    const at = Math.max(fields.project ? timeOf(fields.project) : -Infinity, fields.group_id ? timeOf(fields.group_id) : -Infinity);
    const macPair = { project: projectOf(mac.project), group_id: str(mac.group_id) };
    const macAt = Math.max(fieldTimeOf(mac as never, 'project'), fieldTimeOf(mac as never, 'group_id'));
    const r = resolveOne(PAIR, macPair, pairWrite(mac, fields, input.pairValid), macAt, at, out);
    if (r?.bump) {
      out.fieldTimes.project = r.at!;
      out.fieldTimes.group_id = r.at!;
    } else if (r) {
      const pair = r.take as { project: string; group_id: string };
      if (input.pairValid && !input.pairValid(pair.project, pair.group_id)) {
        // The Mac would refuse it: keep its pair, list the other.
        const prior = out.conflicts.findIndex((c) => c.field === PAIR);
        if (prior !== -1) out.conflicts.splice(prior, 1);
        out.conflicts.push({ field: PAIR, base: pairWrite(mac, fields).base, mac: macPair, replica: pair, kept: 'mac', why: 'invalid-pair', macAt, replicaAt: at });
      } else {
        const pairAt = r.at ?? Math.max(at, macAt);
        if (pair.project !== macPair.project) out.patch.project = pair.project;
        if (pair.group_id !== macPair.group_id) out.patch.group_id = pair.group_id;
        out.fieldTimes.project = pairAt;
        out.fieldTimes.group_id = pairAt;
      }
    }
  }
  return out;
}
