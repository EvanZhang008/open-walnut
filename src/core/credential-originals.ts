/**
 * The original words of every text Walnut keeps masked (credential-text.ts), so a better rule can redo them.
 *
 * A title, a note, a preview or a notification body is stored masked: every reader (a card, a receipt, a push, a
 * sync) reads the masked copy. Masking at write loses the words it masks, so a rule that masked too much (2026-12-07:
 * "Walnut's", commit ids and task ids in lines naming a code) left them lost. Here the original of each masked field
 * is kept, in this machine's own database (never served, never synced: *.sqlite stays out of the home's git), and when
 * the rule changes (its fingerprint) every registered store's fields are redone from their originals: what each exit
 * shows is the current rule's answer.
 *
 *   write    keepMasked(ref, text, how): the masked text to store; its original kept when the rule changed it
 *   change   regenerateMaskedText(stores): on a new fingerprint, each store's live fields masked again from their
 *            originals (a field edited since keeps the edit; lines it kept from the masked copy get their originals)
 *   back out revertLastRegeneration(stores): each field the last run changed, back to what it held before
 *
 * Only the leader keeps originals: a replica stores what the leader sent it.
 */
import path from 'node:path';
import fs from 'node:fs';
import Database, { type Database as DatabaseType } from '../lib/sqlite.js';
import { WALNUT_HOME } from '../constants.js';
import { log } from '../logging/index.js';
import { isFollower } from './server-role.js';
import {
  CREDENTIAL_MASK, credentialFreeText, credentialRuleFingerprint, maskCredentials, unmaskLines, withoutCredentials,
  writtenTitleWithoutCredentials,
} from './credential-text.js';

/**
 * Which strength of the rule a field is kept with: one of the four here, or a store's own derivation from what it
 * keeps as the original (a letter's preview from its body's head: defineMaskHow).
 */
export type MaskHow = string;

const APPLY: Record<string, (text: string, standIn?: string) => string> = {
  written: (t, s) => writtenTitleWithoutCredentials(t, s),
  mask: (t) => maskCredentials(t),
  free: (t, s) => credentialFreeText(t, s),
  without: (t) => withoutCredentials(t),
};

/** What each derivation gives with no rule at all: a field whose masked text equals it keeps no original. */
const RAW: Record<string, (text: string) => string> = {};
const rawOf = (how: MaskHow, text: string): string => (RAW[how] ?? ((t: string) => t))(text);

/**
 * A store's own derivation of a masked field from its kept original, under the current rule (`fn`) and with no rule
 * (`raw`: the same derivation with nothing masked).
 */
export function defineMaskHow(name: string, fn: (text: string, standIn?: string) => string, raw: (text: string) => string): void {
  APPLY[name] = fn;
  RAW[name] = raw;
}

/** A test's stand-in for the rule (the rule an older release had): every write and redo masks with it while set. */
let ruleForTesting: ((how: MaskHow, text: string, standIn?: string) => string) | null = null;
export function _setMaskRuleForTesting(fn: typeof ruleForTesting): void { ruleForTesting = fn; }

/** The text a field shows under the current rule (an unknown derivation: the full rule). */
export function applyMask(how: MaskHow, text: string, standIn?: string): string {
  if (ruleForTesting) return ruleForTesting(how, text, standIn);
  return applyCurrentRule(how, text, standIn);
}

/** The rule this release has, whatever a test set. */
export function applyCurrentRule(how: MaskHow, text: string, standIn?: string): string {
  return (APPLY[how] ?? APPLY.mask)(text, standIn);
}

export interface MaskedRef { kind: string; key: string; field: string }

/** A store whose fields are kept masked: how to read its live fields and how to set one only if it is unchanged. */
export interface MaskedStore {
  kind: string;
  /** Each field the store keeps masked, with the strength it is masked with. */
  fields: Readonly<Record<string, MaskHow>>;
  scan(): AsyncIterable<{ key: string; field: string; live: string; standIn?: string }>;
  /** Sets the field to `next` only while it still holds `expected`; false when it changed or is gone. */
  write(key: string, field: string, expected: string, next: string): Promise<boolean>;
}

interface Row { original: string; masked: string; how: MaskHow; stand_in: string | null }

let handle: DatabaseType | null = null;
/** The fields that have a kept original: most writes have none and touch no database. */
let kept = new Set<string>();
const refKey = (r: MaskedRef): string => `${r.kind}\u0000${r.key}\u0000${r.field}`;
let handleFile = '';
let disabled = false;

/** Tests and a replica: keep nothing (the store's own masked copy is all there is). */
export function setOriginalsKeeping(on: boolean): void { disabled = !on; }

function dbFile(): string { return path.join(WALNUT_HOME, 'credential-originals.sqlite'); }

function db(): DatabaseType | null {
  if (disabled || isFollower()) return null;
  const file = dbFile();
  if (handle && handleFile === file) return handle;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    handle?.close();
    handle = new Database(file);
    handleFile = file;
    handle.exec(`
      CREATE TABLE IF NOT EXISTS originals (
        kind TEXT NOT NULL, key TEXT NOT NULL, field TEXT NOT NULL,
        original TEXT NOT NULL, masked TEXT NOT NULL, how TEXT NOT NULL, stand_in TEXT, at TEXT NOT NULL,
        PRIMARY KEY (kind, key, field)
      );
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS regen_log (
        run TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, field TEXT NOT NULL, prev TEXT NOT NULL, next TEXT NOT NULL
      );
    `);
    kept = new Set((handle.prepare('SELECT kind, key, field FROM originals').all() as MaskedRef[]).map(refKey));
    return handle;
  } catch (err) {
    log.task.warn('credential originals: cannot open the database; masked text is kept without its original', {
      error: err instanceof Error ? err.message : String(err),
    });
    handle = null;
    return null;
  }
}

/** Closes the database (tests switch homes). */
export function closeOriginals(): void { handle?.close(); handle = null; handleFile = ''; kept = new Set(); }

function rowOf(ref: MaskedRef): Row | null {
  const d = db();
  if (!d || !kept.has(refKey(ref))) return null;
  return (d.prepare('SELECT original, masked, how, stand_in FROM originals WHERE kind = ? AND key = ? AND field = ?')
    .get(ref.kind, ref.key, ref.field) as Row | undefined) ?? null;
}

function putRow(ref: MaskedRef, original: string, masked: string, how: MaskHow, standIn?: string): void {
  db()?.prepare(`INSERT INTO originals (kind, key, field, original, masked, how, stand_in, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (kind, key, field) DO UPDATE SET original = excluded.original, masked = excluded.masked, how = excluded.how,
    stand_in = excluded.stand_in, at = excluded.at`)
    .run(ref.kind, ref.key, ref.field, original, masked, how, standIn ?? null, new Date().toISOString());
  kept.add(refKey(ref));
}

function dropRow(ref: MaskedRef): void {
  if (!kept.has(refKey(ref))) return;
  db()?.prepare('DELETE FROM originals WHERE kind = ? AND key = ? AND field = ?').run(ref.kind, ref.key, ref.field);
  kept.delete(refKey(ref));
}

/** Forgets every kept original of a record that is gone (a deleted task). */
export function forgetOriginals(kind: string, key: string): void {
  db()?.prepare('DELETE FROM originals WHERE kind = ? AND key = ?').run(kind, key);
  for (const k of [...kept]) if (k.startsWith(`${kind}\u0000${key}\u0000`)) kept.delete(k);
}

/**
 * Lines masked upstream of a store, with their originals: the self-report is masked as a whole before its parts reach
 * the note, the summary and the memory, so their writers find the original lines here. Bounded, newest kept.
 */
const recentLines = new Map<string, string>();
const RECENT_MAX = 4000;

/** maskCredentials, remembering each line it changed for keepMasked. */
export function maskRemembering(text: string): string {
  const out = maskCredentials(text);
  if (out === text) return out;
  const o = text.split('\n');
  const m = out.split('\n');
  if (o.length === m.length) {
    m.forEach((line, i) => {
      if (line === o[i]) return;
      recentLines.delete(line);
      recentLines.set(line, o[i]);
    });
    while (recentLines.size > RECENT_MAX) recentLines.delete(recentLines.keys().next().value as string);
  }
  return out;
}

function originalOf(incoming: string, row: Row | null): string {
  // The field as last stored: its kept original (a derivation's source too, which may show no mask).
  if (row && incoming === row.masked) return row.original;
  if (!incoming.includes(CREDENTIAL_MASK)) return incoming;
  const pairs: Array<readonly [string, string]> = [];
  if (row) pairs.push([row.masked, row.original]);
  if (recentLines.size) {
    const lines = incoming.split('\n').filter((l) => recentLines.has(l));
    if (lines.length) pairs.push([lines.join('\n'), lines.map((l) => recentLines.get(l)!).join('\n')]);
  }
  return unmaskLines(incoming, pairs);
}

/**
 * The text to store for a masked field: `text` masked with `how`, and its original kept when the rule changed it.
 * A text that holds masks it read from a masked copy (a rewrite of a note) gets those lines' originals back first.
 */
export function keepMasked(ref: MaskedRef, text: string, how: MaskHow, standInGiven?: string | (() => string)): string {
  // A stand-in is worked out only when a text has nothing else left (a thread's first words).
  let standInWords: string | undefined;
  const standInOf = (): string | undefined => {
    if (typeof standInGiven !== 'function') return standInGiven;
    return (standInWords ??= standInGiven());
  };
  const masked0 = (t: string): string => (how === 'written' && typeof standInGiven === 'function' && !ruleForTesting
    ? writtenTitleWithoutCredentials(t, standInOf as () => string) : applyMask(how, t, standInOf()));
  db(); // loads which fields have a kept original
  if (!text) { dropRow(ref); return text; }
  // The common write: no mask in it, nothing to mask, no original kept.
  if (!text.includes(CREDENTIAL_MASK) && !kept.has(refKey(ref))) {
    const masked = masked0(text);
    if (masked === rawOf(how, text)) return masked;
  }
  const row = rowOf(ref);
  const original = originalOf(text, row);
  const masked = masked0(original);
  try {
    if (masked !== rawOf(how, original)) putRow(ref, original, masked, how, standInOf());
    else if (row) dropRow(ref);
  } catch (err) {
    log.task.warn('credential originals: keeping an original failed; the masked text is stored', {
      kind: ref.kind, key: ref.key, field: ref.field, error: err instanceof Error ? err.message : String(err),
    });
  }
  return masked;
}

/** The fingerprint the stored fields were last masked with. */
function storedFingerprint(): string | null {
  const r = db()?.prepare("SELECT v FROM meta WHERE k = 'fingerprint'").get() as { v: string } | undefined;
  return r?.v ?? null;
}

function setFingerprint(v: string): void {
  db()?.prepare("INSERT INTO meta (k, v) VALUES ('fingerprint', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v").run(v);
}

export interface RegenerationReport { ran: boolean; fingerprint: string; scanned: number; changed: number; skipped: number; run?: string }

/**
 * Masks every registered store's fields again with the current rule, when it is not the one they were masked with
 * (or `force`). A field holds its original masked anew; one edited since keeps the edit (lines kept from the masked
 * copy get their originals). Each change is logged, so revertLastRegeneration can put it back.
 */
export async function regenerateMaskedText(
  stores: readonly MaskedStore[],
  opts: {
    force?: boolean; fingerprint?: string; apply?: (how: MaskHow, text: string, standIn?: string) => string;
    /** Count only: each change is given to `onChange` (the new text, masked) and nothing is written. */
    dryRun?: boolean; onChange?: (kind: string, key: string, field: string, next: string) => void;
  } = {},
): Promise<RegenerationReport> {
  const fingerprint = opts.fingerprint ?? credentialRuleFingerprint();
  const report: RegenerationReport = { ran: false, fingerprint, scanned: 0, changed: 0, skipped: 0 };
  const d = db();
  if (!d) return report;
  if (!opts.force && storedFingerprint() === fingerprint) return report;
  const apply = opts.apply ?? applyMask;
  const run = new Date().toISOString();
  report.ran = true;
  report.run = run;
  const logChange = d.prepare('INSERT INTO regen_log (run, kind, key, field, prev, next) VALUES (?, ?, ?, ?, ?, ?)');
  for (const store of stores) {
    for await (const item of store.scan()) {
      if (!store.fields[item.field] || !item.live) continue;
      report.scanned++;
      if (report.scanned % 200 === 0) await new Promise((r) => setImmediate(r));
      const ref = { kind: store.kind, key: item.key, field: item.field };
      const row = rowOf(ref);
      // A field kept with its own derivation is redone from its kept source; one with none, from what it shows.
      const how = row?.how ?? store.fields[item.field];
      const standIn = item.standIn ?? row?.stand_in ?? undefined;
      const original = originalOf(item.live, row);
      const next = apply(how, original, standIn);
      if (opts.dryRun) {
        if (next !== item.live) { report.changed++; opts.onChange?.(ref.kind, ref.key, ref.field, next); }
        continue;
      }
      if (next !== item.live) {
        // The field's text before is logged first: the log is the backup a revert writes back.
        const logged = logChange.run(run, ref.kind, ref.key, ref.field, item.live, next);
        if (!(await store.write(item.key, item.field, item.live, next))) {
          d.prepare('DELETE FROM regen_log WHERE rowid = ?').run(logged.lastInsertRowid);
          report.skipped++;
          continue;
        }
        report.changed++;
      }
      if (next !== rawOf(how, original)) putRow(ref, original, next, how, standIn);
      else if (row) dropRow(ref);
    }
  }
  if (opts.dryRun) return report;
  setFingerprint(fingerprint);
  log.task.info('credential originals: masked text redone with the current rule', { ...report });
  return report;
}

/**
 * A revert asked for by hand: `sqlite3 ~/.open-walnut/credential-originals.sqlite "INSERT OR REPLACE INTO meta
 * VALUES ('revert', '1')"`, then the next start backs out the last run instead of redoing anything.
 */
export function takeRevertRequest(): boolean {
  const d = db();
  const r = d?.prepare("SELECT v FROM meta WHERE k = 'revert'").get() as { v: string } | undefined;
  if (!d || !r) return false;
  d.prepare("DELETE FROM meta WHERE k = 'revert'").run();
  return true;
}

/** Puts back every field the last regeneration changed and that still holds what it wrote. */
export async function revertLastRegeneration(stores: readonly MaskedStore[]): Promise<{ run: string | null; reverted: number; skipped: number }> {
  const d = db();
  if (!d) return { run: null, reverted: 0, skipped: 0 };
  const last = d.prepare('SELECT max(run) AS run FROM regen_log').get() as { run: string | null } | undefined;
  const run = last?.run ?? null;
  if (!run) return { run, reverted: 0, skipped: 0 };
  const byKind = new Map(stores.map((s) => [s.kind, s]));
  let reverted = 0;
  let skipped = 0;
  const rows = d.prepare('SELECT kind, key, field, prev, next FROM regen_log WHERE run = ?').all(run) as Array<{ kind: string; key: string; field: string; prev: string; next: string }>;
  for (const r of rows) {
    const store = byKind.get(r.kind);
    if (store && (await store.write(r.key, r.field, r.next, r.prev))) reverted++;
    else skipped++;
  }
  d.prepare('DELETE FROM regen_log WHERE run = ?').run(run);
  // Held at this rule: the next start redoes nothing until the rule changes again.
  setFingerprint(credentialRuleFingerprint());
  return { run, reverted, skipped };
}
