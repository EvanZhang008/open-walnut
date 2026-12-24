/**
 * The original words of every text Walnut keeps masked (credential-text.ts), so a better rule can redo them.
 *
 * A title, a preview or a notification body is stored masked: every reader (a card, a receipt, a push, a sync) reads
 * the masked copy. Masking at write loses the words it masks, so a rule that masked too much (2026-12-07: "Walnut's",
 * commit ids and alarm names) left them lost. Here the original of each masked field is kept, in this machine's own
 * database (never served by a route, never in the home's git: *.sqlite stays out of it; the user's own backups copy
 * it as they copy the raw messages it came from), and when the rule changes (its fingerprint) every registered
 * store's fields are redone from their originals: what each exit shows is the current rule's answer.
 *
 *   write    keepMasked(ref, text, how): the masked text to store; its original kept when the rule changed it.
 *            A text masked upstream (a title the model wrote, the self-report) finds its original among the lines
 *            the rule masked a moment ago (setMaskObserver), or in the field's own row.
 *   read     maskedView(ref, stored, how): a field redone on each read (a thread's title), from its row.
 *   change   regenerateMaskedText(stores): on a new fingerprint, each store's live fields masked again from their
 *            originals (compare-and-set: a field edited since keeps the edit).
 *   back out revertLastRegeneration(stores): each field the last run changed, back to what it held before.
 *   gone     sweepOriginals(stores): the originals of fields no store holds any more are forgotten.
 *
 * Only the leader keeps originals: a replica stores what the leader sent it.
 */
import path from 'node:path';
import fs from 'node:fs';
import Database, { type Database as DatabaseType } from '../lib/sqlite.js';
import { WALNUT_HOME } from '../constants.js';
import { reopenIfWiped } from '../lib/sqlite-wiped.js';
import { log } from '../logging/index.js';
import { isFollower } from './server-role.js';
import {
  CREDENTIAL_MASK, credentialFreeText, credentialRuleFingerprint, maskCredentials, setMaskObserver, withoutCredentials,
  writtenTitleWithoutCredentials,
} from './credential-text.js';

/**
 * Which strength of the rule a field is kept with: one of the five here, or a store's own derivation from what it
 * keeps as the original (a letter's preview from its body's head: defineMaskHow).
 *
 *   upstream  only the lines masked before the text reached the store (the self-report's), by the full rule; the
 *             words a person or an agent wrote into a note are stored as written. Its stand-in is the list of
 *             those lines' originals.
 */
export type MaskHow = string;

function listOf(s: string | undefined | null): string[] {
  if (!s) return [];
  try { const v: unknown = JSON.parse(s); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; } catch { return []; }
}

const APPLY: Record<string, (text: string, standIn?: string) => string> = {
  written: (t, s) => writtenTitleWithoutCredentials(t, s),
  mask: (t) => maskCredentials(t),
  free: (t, s) => credentialFreeText(t, s),
  without: (t) => withoutCredentials(t),
  upstream: (t, s) => {
    const lines = new Set(listOf(s));
    return lines.size ? t.split('\n').map((l) => (lines.has(l) ? applyMask('mask', l) : l)).join('\n') : t;
  },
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

/** A kept original. `masked`: the masked forms the field was handed back (a JSON list, newest last). */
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

function openDb(file: string): DatabaseType {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const d = new Database(file);
  d.exec(`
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
  return d;
}

function db(): DatabaseType | null {
  if (disabled || isFollower()) return null;
  const file = dbFile();
  try {
    if (handle && handleFile === file) {
      // A test that removed the home gets a fresh database (lib/sqlite-wiped.ts).
      const served = reopenIfWiped(file, handle, () => openDb(file), (old) => old.close());
      if (served !== handle) { handle = served; kept = loadKept(served); }
      return handle;
    }
    handle?.close();
    handle = openDb(file);
    handleFile = file;
    kept = loadKept(handle);
    return handle;
  } catch (err) {
    log.task.warn('credential originals: cannot open the database; masked text is kept without its original', {
      error: err instanceof Error ? err.message : String(err),
    });
    handle = null;
    return null;
  }
}

function loadKept(d: DatabaseType): Set<string> {
  return new Set((d.prepare('SELECT kind, key, field FROM originals').all() as MaskedRef[]).map(refKey));
}

/** Closes the database (tests switch homes). */
export function closeOriginals(): void { handle?.close(); handle = null; handleFile = ''; kept = new Set(); remembered.length = 0; }

function rowOf(ref: MaskedRef): Row | null {
  return rowIn(db(), ref);
}

/** rowOf on a handle already open (a loop opens it once: db() may touch the file system). */
function rowIn(d: DatabaseType | null, ref: MaskedRef): Row | null {
  if (!d || !kept.has(refKey(ref))) return null;
  return (d.prepare('SELECT original, masked, how, stand_in FROM originals WHERE kind = ? AND key = ? AND field = ?')
    .get(ref.kind, ref.key, ref.field) as Row | undefined) ?? null;
}

/** The masked forms a row was handed back, and the one the current rule gives. */
function formsOf(row: Row): string[] {
  return [...listOf(row.masked), applyMask(row.how, row.original, row.stand_in ?? undefined)];
}

function putRow(ref: MaskedRef, original: string, masked: string, how: MaskHow, standIn: string | undefined, prev: Row | null): void {
  putRowIn(db(), ref, original, masked, how, standIn, prev);
}

function putRowIn(d: DatabaseType | null, ref: MaskedRef, original: string, masked: string, how: MaskHow, standIn: string | undefined, prev: Row | null): void {
  // The forms of the same original are kept (a reader may still hold an older one); a new original starts afresh.
  const forms = prev && prev.original === original ? listOf(prev.masked).filter((f) => f !== masked) : [];
  const list = JSON.stringify([...forms.slice(-3), masked]);
  if (prev && prev.original === original && prev.masked === list && prev.how === how && (prev.stand_in ?? undefined) === standIn) return;
  if (!d) return;
  d.prepare(`INSERT INTO originals (kind, key, field, original, masked, how, stand_in, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (kind, key, field) DO UPDATE SET original = excluded.original, masked = excluded.masked, how = excluded.how,
    stand_in = excluded.stand_in, at = excluded.at`)
    .run(ref.kind, ref.key, ref.field, original, list, how, standIn ?? null, new Date().toISOString());
  kept.add(refKey(ref));
}

function dropRow(ref: MaskedRef): void {
  if (!kept.has(refKey(ref))) return;
  db()?.prepare('DELETE FROM originals WHERE kind = ? AND key = ? AND field = ?').run(ref.kind, ref.key, ref.field);
  kept.delete(refKey(ref));
}

/**
 * Lines the rule masked a moment ago, with their originals (credential-text.ts tells each one): a store handed a text
 * masked upstream (a title the model wrote, the self-report's lines in a note) finds its original here, on a write only
 * (a regeneration reads each field's own row). Bounded and short-lived (30 s); a masked line that two different
 * originals gave is used for neither, and a line put back is used only when the store's own rule masks every value
 * in it again (a title cut short may have lost the words that named its value).
 */
interface Remembered { o: string; m: string; at: number }
const remembered: Remembered[] = [];
const REMEMBER_MAX = 1000;
const REMEMBER_MS = 30_000;

function remember(o: string, m: string): void {
  if (disabled || m.length > 4000 || !m.includes(CREDENTIAL_MASK)) return;
  const now = Date.now();
  const last = remembered[remembered.length - 1];
  if (last && last.o === o && last.m === m) { last.at = now; return; }
  remembered.push({ o, m, at: now });
  while (remembered.length > REMEMBER_MAX || (remembered.length && now - remembered[0].at > REMEMBER_MS)) remembered.shift();
}
setMaskObserver(remember);

/** maskCredentials under the rule a test set too, remembering each line it changed for keepMasked. */
export function maskRemembering(text: string): string {
  const out = applyMask('mask', text);
  if (out === text) return out;
  const o = text.split('\n');
  const m = out.split('\n');
  if (o.length === m.length) m.forEach((line, i) => { if (line !== o[i]) remember(o[i], line); });
  return out;
}

const collapse = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** The values a masked line hid in its original, in order; null when the two do not line up. */
function valuesOf(o: string, m: string): string[] | null {
  const parts = m.split(CREDENTIAL_MASK);
  if (!o.startsWith(parts[0])) return null;
  let pos = parts[0].length;
  const values: string[] = [];
  for (let i = 1; i < parts.length; i++) {
    const next = parts[i];
    let end: number;
    if (i === parts.length - 1) end = next ? (o.endsWith(next) ? o.length - next.length : -1) : o.length;
    else end = next ? o.indexOf(next, pos + 1) : -1;
    if (end <= pos) return null;
    values.push(o.slice(pos, end));
    pos = end + next.length;
  }
  return values;
}

/**
 * The line `t` (a masked line, maybe cut short or with its spaces folded) with the values of the remembered pair put
 * back, when its words line up with the pair's masked line; null when they do not.
 */
function restoreLine(t: string, o: string, m: string): string | null {
  const tp = t.split(CREDENTIAL_MASK);
  const mp = m.split(CREDENTIAL_MASK);
  if (tp.length < 2 || tp.length > mp.length) return null;
  const values = valuesOf(o, m);
  if (!values) return null;
  // The words before the first mask may have gained a prefix (`worker: password: •••`) or lost one.
  const t0 = collapse(tp[0]), m0 = collapse(mp[0]);
  if (!t0.endsWith(m0) && !m0.endsWith(t0)) return null;
  for (let i = 1; i < tp.length - 1; i++) if (collapse(tp[i]) !== collapse(mp[i])) return null;
  // The words after the last mask may be cut short (`… to si…`) or go on with the next lines' words, a
  // title squashing its message's lines into one (`… to sign in Then open the console`).
  const tail = collapse(tp[tp.length - 1]).replace(/(?:…|\.\.\.)$/, '');
  const pairTail = collapse(mp[tp.length - 1]);
  // A run-on needs words of the pair's own after its last mask: a bare `•••` at a line's end fits any title.
  if (!pairTail.startsWith(tail) && !(pairTail && tp.length === mp.length && tail.startsWith(pairTail))) return null;
  let out = tp[0];
  for (let i = 1; i < tp.length; i++) out += values[i - 1] + tp[i];
  return out;
}

/** One line's original from the pairs: only when every pair that fits gives the same answer. */
function restoreFrom(line: string, pairs: ReadonlyArray<readonly [o: string, m: string]>, needWords: boolean): string | null {
  // A line of masks and signs alone (`•••`) fits any pair: only its own row may restore it.
  if (needWords && line.split(CREDENTIAL_MASK).join('').replace(/[^\p{L}\p{N}]/gu, '').length < 3) return null;
  // A cheap first look: some of the line's words between masks are in the pair's masked line.
  // The first words may carry a prefix the pair has not (`worker: password: •••`): they count when they end with the
  // pair's first words.
  const parts = line.split(CREDENTIAL_MASK).map((p) => collapse(p).replace(/(?:…|\.\.\.)$/, ''));
  const keys = parts.filter((p) => p.length >= 3);
  let found: string | null = null;
  for (const [o, m] of pairs) {
    const mc = collapse(m);
    const m0 = collapse(m.split(CREDENTIAL_MASK)[0]);
    if (keys.length && !keys.some((k) => mc.includes(k)) && !(m0.length >= 3 && parts[0].endsWith(m0))) continue;
    const r = line === m ? o : restoreLine(line, o, m);
    if (r === null) continue;
    if (found !== null && found !== r) return null;
    found = r;
  }
  return found;
}

/** The strength a restored line is checked with: the field's own, or the full rule for a store's own derivation. */
const CHECK_HOW = new Set(['written', 'mask', 'free', 'without']);

/**
 * The original of a text handed to a store: the field's kept original, or its masked lines put back. A line exactly
 * as the field's own row masked it gets its original (a better rule then judges it anew); a line changed since (cut,
 * shortened, words taken out) and a line from the rule's recent memory (`recent`: a write, never a regeneration) get
 * their values back only when the field's own strength (`how`) masks every one of them again: an edit that took out
 * the words naming a value keeps its mask.
 */
function originalOf(incoming: string, row: Row | null, how: MaskHow, recentToo: boolean): string {
  if (row && formsOf(row).includes(incoming)) return row.original;
  if (!incoming.includes(CREDENTIAL_MASK)) return incoming;
  const own: Array<[string, string]> = [];
  if (row) {
    const o = row.original.split('\n');
    for (const form of formsOf(row)) {
      const m = form.split('\n');
      if (m.length === o.length) m.forEach((line, i) => { if (line !== o[i]) own.push([o[i], line]); });
      else own.push([row.original, form]);
    }
  }
  const now = Date.now();
  const recent = recentToo ? remembered.filter((r) => now - r.at <= REMEMBER_MS).map((r) => [r.o, r.m] as const) : [];
  const check = CHECK_HOW.has(how) ? how : 'mask';
  return incoming.split('\n').map((line) => {
    if (!line.includes(CREDENTIAL_MASK)) return line;
    const exact = own.filter(([, m]) => m === line).map(([o]) => o);
    if (exact.length && exact.every((o) => o === exact[0])) return exact[0];
    const back = restoreFrom(line, own, false) ?? (recent.length ? restoreFrom(line, recent, true) : null);
    return back !== null && maskedAgain(line, back, check) ? back : line;
  }).join('\n');
}

/** True when `how` masks every value `back` put into the masked `line`. */
function maskedAgain(line: string, back: string, how: MaskHow): boolean {
  const values = valuesOf(back, line);
  if (!values) return false;
  const again = applyMask(how, back);
  return values.every((v) => !v.trim() || !again.includes(v));
}

/** For `upstream`: the original lines that came in masked (the self-report's), as the field's stand-in. */
function upstreamLines(incoming: string, original: string, row: Row | null): string | undefined {
  const o = original.split('\n');
  const t = incoming.split('\n');
  const lines = new Set(t.length === o.length ? o.filter((l, i) => t[i] !== l) : []);
  // The same text handed back whole keeps the lines its row named.
  if (row && row.original === original) for (const l of listOf(row.stand_in)) lines.add(l);
  const named = [...lines].filter((l) => o.includes(l));
  return named.length ? JSON.stringify(named) : undefined;
}

/**
 * The text to store for a masked field: `text` masked with `how`, and its original kept when the rule changed it.
 * A text that holds masks (a rewrite of a masked note, a title masked upstream) gets those lines' originals back first.
 */
export function keepMasked(ref: MaskedRef, text: string, how: MaskHow, standInGiven?: string | (() => string)): string {
  // A stand-in is worked out only when a text has nothing else left (a thread's first words).
  let standInWords: string | undefined;
  const standInOf = (): string | undefined => {
    if (typeof standInGiven !== 'function') return standInGiven;
    return (standInWords ??= standInGiven());
  };
  const masked0 = (t: string, s?: string): string => (how === 'written' && typeof standInGiven === 'function' && !ruleForTesting
    ? writtenTitleWithoutCredentials(t, standInOf as () => string) : applyMask(how, t, s));
  try {
    db(); // loads which fields have a kept original
    if (!text) { dropRow(ref); return text; }
    // The common write: no mask in it, nothing to mask, no original kept.
    if (!text.includes(CREDENTIAL_MASK) && !kept.has(refKey(ref))) {
      if (how === 'upstream') return text;
      const masked = masked0(text, standInOf());
      if (masked === rawOf(how, text)) return masked;
    }
    const row = rowOf(ref);
    const original = originalOf(text, row, how, true);
    const standIn = how === 'upstream' ? upstreamLines(text, original, row) : standInOf();
    const masked = masked0(original, standIn);
    if (masked !== rawOf(how, original)) putRow(ref, original, masked, how, standIn, row);
    else if (row) dropRow(ref);
    return masked;
  } catch (err) {
    log.task.warn('credential originals: keeping an original failed; the masked text is stored', {
      kind: ref.kind, key: ref.key, field: ref.field, error: err instanceof Error ? err.message : String(err),
    });
    return how === 'upstream' ? text : masked0(text, standInOf());
  }
}

/** The text keepMasked would store for an `upstream` field, with no original kept or dropped: for judging a write first. */
export function maskedPreview(ref: MaskedRef, text: string): string {
  try {
    const row = rowOf(ref);
    const original = originalOf(text, row, 'upstream', true);
    return applyMask('upstream', original, upstreamLines(text, original, row));
  } catch { return text; }
}

/**
 * A field redone on every read (a thread's written title): what it shows under the current rule, from its kept
 * original when the stored text is one of the forms it was handed; the row itself is not moved.
 */
export function maskedView(ref: MaskedRef, stored: string, how: MaskHow, standIn?: string | (() => string)): string {
  try {
    const row = rowOf(ref);
    if (row && formsOf(row).includes(stored)) {
      return how === 'written' && typeof standIn === 'function' && !ruleForTesting
        ? writtenTitleWithoutCredentials(row.original, standIn) : applyMask(how, row.original, typeof standIn === 'function' ? undefined : standIn);
    }
  } catch { /* a new text: kept below */ }
  return keepMasked(ref, stored, how, standIn);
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
 * (or `force`). A field holds its original masked anew; one edited since keeps the edit. Each change is logged
 * before it is written (the backup a revert writes back), and every original stays kept.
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
  let work = 0;
  for (const store of stores) {
    for await (const item of store.scan()) {
      if (!store.fields[item.field] || !item.live) continue;
      report.scanned++;
      // Yield by the work done, not the count: a long note costs more than a title.
      work += 1 + (item.live.length >> 10);
      if (work >= 200) { work = 0; await new Promise((r) => setImmediate(r)); }
      const ref = { kind: store.kind, key: item.key, field: item.field };
      const row = rowIn(d, ref);
      // A field kept with its own derivation is redone from its kept source; one with none, from what it shows.
      const how = row?.how ?? store.fields[item.field];
      const original = originalOf(item.live, row, how, false);
      const standIn = how === 'upstream' ? (row?.stand_in ?? undefined) : item.standIn ?? row?.stand_in ?? undefined;
      const next = apply(how, original, standIn);
      if (opts.dryRun) {
        if (next !== item.live) { report.changed++; opts.onChange?.(ref.kind, ref.key, ref.field, next); }
        continue;
      }
      if (next !== item.live) {
        const logged = logChange.run(run, ref.kind, ref.key, ref.field, item.live, next);
        if (!(await store.write(item.key, item.field, item.live, next))) {
          d.prepare('DELETE FROM regen_log WHERE rowid = ?').run(logged.lastInsertRowid);
          report.skipped++;
          continue;
        }
        report.changed++;
      }
      // The original stays kept even when the new rule leaves it whole: a revert or a later rule may need it.
      if (row || next !== rawOf(how, original)) putRowIn(d, ref, original, next, how, standIn, row);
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

/**
 * Puts back every field the last regeneration changed and that still holds what it wrote. The originals stay kept,
 * with what each field holds again among their forms, so a later rule redoes them.
 */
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
    if (store && (await store.write(r.key, r.field, r.next, r.prev))) {
      reverted++;
      const ref = { kind: r.kind, key: r.key, field: r.field };
      const row = rowIn(d, ref);
      if (row) putRowIn(d, ref, row.original, r.prev, row.how, row.stand_in ?? undefined, row);
    } else skipped++;
  }
  d.prepare('DELETE FROM regen_log WHERE run = ?').run(run);
  // Held at this rule: the next start redoes nothing until the rule changes again.
  setFingerprint(credentialRuleFingerprint());
  return { run, reverted, skipped };
}

/**
 * Forgets the originals of every field the stores no longer hold (a deleted task, card, letter or session, a field
 * emptied since), and the logs of runs before the last. Kinds redone on read (no store) are left.
 */
export async function sweepOriginals(stores: readonly MaskedStore[]): Promise<number> {
  const d = db();
  if (!d || !kept.size) return 0;
  // Only what was kept before the scan: a field kept while it ran is not judged by a scan that missed it.
  const before = [...kept];
  const seen = new Set<string>();
  let n = 0;
  for (const store of stores) {
    for await (const item of store.scan()) {
      if (item.live) seen.add(refKey({ kind: store.kind, key: item.key, field: item.field }));
      if (++n % 500 === 0) await new Promise((r) => setImmediate(r));
    }
  }
  const kinds = new Set(stores.map((s) => s.kind));
  const gone = before.filter((k) => kept.has(k) && kinds.has(k.split('\u0000')[0]) && !seen.has(k));
  const del = d.prepare('DELETE FROM originals WHERE kind = ? AND key = ? AND field = ?');
  for (const k of gone) {
    const [kind, key, field] = k.split('\u0000');
    del.run(kind, key, field);
    kept.delete(k);
  }
  d.prepare('DELETE FROM regen_log WHERE run < (SELECT max(run) FROM regen_log)').run();
  return gone.length;
}
