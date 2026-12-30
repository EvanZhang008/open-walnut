/**
 * What a fold wrote into a letter (credentialAsk.also: the other machines of a sign-in round; and
 * joinedOps: the alert sends a letter took, letter-fold.ts), kept beside the index so a rewrite of
 * the index by an older Walnut does not lose it. An older release rebuilds every letter from the
 * fields it knows and writes the index back without these two (v0.6.50 does); the round letter then
 * forgot its other machines and closed on the Mac's renewal alone, and an alert's retry folded its
 * words in a second time (Walnut VP, 12-22).
 *
 * `folds.json` holds both fields of every open letter that has one. Every index this Walnut writes
 * carries `foldsKept: true` at its top, a field an older release drops with the rest it does not
 * know: an index without it was last written by an older Walnut, and only then does a reader fill
 * the two fields back, where a letter lacks them and its ask still names the same machine and kind.
 * An index with it is read as it is, whoever wrote it (another process, another machine's copy taken
 * by the sync), so a narrowed ask stays narrowed (2026-12-22 review: comparing write times put a
 * narrowing by another process back). An older Walnut never reads the file, so it never undoes it.
 * `credentialAsked` is not kept here: lost to an older Walnut it costs one wrong reminder, and no ask.
 */
import path from 'node:path';
import { writeJsonFile } from '../../utils/fs.js';
import { readJsonFileKept } from '../../utils/json-kept.js';
import { normalizeCredentialAsk, type CredentialScope } from './credential-ask.js';
import { JOINED_OPS_MAX, type LetterStoreFile } from './normalize.js';
import type { LetterRecord } from './types.js';

export const FOLDS_FILE = 'folds.json';

/** The most letters it keeps: the newest open ones that hold a fold. */
const KEEP_MAX = 500;

interface KeptFold {
  /** The ask's own machine and kind: `also` is filled only into the same ask. */
  host?: string;
  kind?: string;
  also?: CredentialScope[];
  joinedOps?: string[];
}

export interface FoldKeep {
  version: 1;
  letters: Record<string, KeptFold>;
}

/** The keep of `store` as just written. */
export function foldKeepOf(store: LetterStoreFile): FoldKeep {
  const letters: Record<string, KeptFold> = {};
  const open = store.letters
    .filter((l) => !l.archived && (l.credentialAsk?.also?.length || l.joinedOps?.length))
    .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
    .slice(0, KEEP_MAX);
  for (const l of open) {
    letters[l.id] = {
      ...(l.credentialAsk?.also?.length ? { host: l.credentialAsk.host, kind: l.credentialAsk.kind, also: l.credentialAsk.also } : {}),
      ...(l.joinedOps?.length ? { joinedOps: l.joinedOps } : {}),
    };
  }
  return { version: 1, letters };
}

function keepOf(raw: unknown): FoldKeep | null {
  const r = raw as Partial<FoldKeep> | null;
  if (!r || r.version !== 1 || !r.letters || typeof r.letters !== 'object') return null;
  return r as FoldKeep;
}

/** Fill what an older Walnut dropped from one letter of an index it wrote (no `foldsKept`). */
export function restoreFold(letter: LetterRecord, keep: FoldKeep | null): void {
  if (!keep || letter.archived) return;
  const kept = keep.letters[letter.id];
  if (!kept) return;
  const ask = letter.credentialAsk;
  if (ask && !ask.also?.length && kept.also?.length && kept.host === ask.host && kept.kind === ask.kind) {
    const whole = normalizeCredentialAsk({ ...ask, also: kept.also });
    if (whole) letter.credentialAsk = whole;
  }
  if (!letter.joinedOps?.length && Array.isArray(kept.joinedOps)) {
    const ops = kept.joinedOps.filter((o): o is string => typeof o === 'string' && !!o).slice(-JOINED_OPS_MAX);
    if (ops.length) letter.joinedOps = ops;
  }
}

/** restoreFold over a whole store, when an older Walnut wrote its index. */
export function restoreFolds(store: LetterStoreFile, keep: FoldKeep | null): void {
  if (!keep || store.foldsKept) return;
  for (const letter of store.letters) restoreFold(letter, keep);
}

export async function readFoldKeep(dir: string): Promise<FoldKeep | null> {
  try {
    return keepOf(await readJsonFileKept<unknown>(path.join(dir, FOLDS_FILE), null));
  } catch {
    return null;
  }
}

/** Write the keep of this write when it changed (most writes, a read mark or a pin, change none). */
export async function writeFoldKeep(dir: string, before: FoldKeep | null, next: FoldKeep): Promise<void> {
  if (JSON.stringify(next.letters) === JSON.stringify(before?.letters ?? {})) return;
  await writeJsonFile(path.join(dir, FOLDS_FILE), next);
}
