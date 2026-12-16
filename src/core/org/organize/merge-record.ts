/**
 * What the Organize key's merge action keeps for a node (merge.action.ts), in the thread check's own
 * store (thread-audit-store.ts NodeAudit.organize; no store file of its own):
 *
 *   proposals  the pairs of the last run he has neither applied nor skipped: which card would move
 *              into which, how sure the read was, why they are one subject, what he keeps;
 *   skipped    the pairs he kept apart, by what both cards read as then (thread-audit-rules.ts
 *              pairSigEitherHash): such a pair is not proposed again while both cards are unchanged;
 *   applied    the merges he applied here, newest first: which thread went into which, the moved
 *              thread's title and when, so the page can offer Split back after a reload;
 *   stale      what the stale action sent (stale-record.ts): kept here so one store holds all of it.
 *
 * Nothing here merges: a proposal becomes a merge only on his Apply. Pure, no node-only import.
 */
import { validStale, type StaleRecord } from './stale-record.js';

/** One side of a proposal: the thread, its title and the task that keeps it. */
export interface ProposalCard { id: string; title: string; task: string }

/** A proposal as he reads it. `from` would move into `into`. */
export interface MergeProposal {
  from: ProposalCard;
  into: ProposalCard;
  /** The read was sure they are one subject; false: it was not, or no model read the pair. */
  sure: boolean;
  /** Why they are one subject, one line. */
  why: string;
  /** What he keeps when they are one card, one line. */
  keeps: string;
}

/** A proposal as stored: with its pair's key, what both cards read as when it was made, and when. */
export interface StoredProposal extends MergeProposal { key: string; sig: string; at: string }

/** A pair he kept apart: what both cards read as then, when, and who said so. */
export interface SkippedPair { sig: string; at: string; by: string }

/** A merge he applied: `from` went into `into`. `title`: the moved thread's, which a split back gives it again. */
export interface AppliedMerge { from: string; into: string; title: string; at: string; by: string }

export interface OrganizeMerges {
  at: string;
  proposals: StoredProposal[];
  skipped?: Record<string, SkippedPair>;
  applied?: AppliedMerge[];
  stale?: StaleRecord;
}

export const PROPOSALS_MAX = 20;
export const SKIPPED_MAX = 200;
export const APPLIED_MAX = 30;
const LINE_MAX = 200;

const isStr = (v: unknown): v is string => typeof v === 'string';
const line = (s: string): string => s.replace(/\s+/g, ' ').trim().slice(0, LINE_MAX);
const card = (v: unknown): ProposalCard | null => {
  const c = v as Partial<ProposalCard> | null | undefined;
  return c && typeof c === 'object' && isStr(c.id) && isStr(c.title) && isStr(c.task) ? { id: c.id, title: c.title, task: c.task } : null;
};

/** The record as read from the store: malformed rows left out; undefined when nothing of it is whole. Pure. */
export function validMerges(raw: unknown): OrganizeMerges | undefined {
  const r = raw as Partial<OrganizeMerges> | null | undefined;
  if (!r || typeof r !== 'object' || Array.isArray(r)) return undefined;
  const proposals: StoredProposal[] = [];
  for (const p of Array.isArray(r.proposals) ? r.proposals as Array<Partial<StoredProposal>> : []) {
    const [from, into] = [card(p?.from), card(p?.into)];
    if (!p || !from || !into || !isStr(p.key) || !isStr(p.sig) || !isStr(p.at)) continue;
    proposals.push({ key: p.key, sig: p.sig, at: p.at, from, into, sure: p.sure === true, why: line(isStr(p.why) ? p.why : ''), keeps: line(isStr(p.keeps) ? p.keeps : '') });
  }
  const skipped: Record<string, SkippedPair> = {};
  const rows = r.skipped && typeof r.skipped === 'object' && !Array.isArray(r.skipped) ? r.skipped as Record<string, Partial<SkippedPair>> : {};
  for (const [key, s] of Object.entries(rows)) if (s && isStr(s.sig) && isStr(s.at) && isStr(s.by)) skipped[key] = { sig: s.sig, at: s.at, by: s.by };
  const applied = (Array.isArray(r.applied) ? r.applied as Array<Partial<AppliedMerge>> : [])
    .filter((a): a is AppliedMerge => !!a && isStr(a.from) && isStr(a.into) && isStr(a.title) && isStr(a.at) && isStr(a.by))
    .map((a) => ({ from: a.from, into: a.into, title: a.title, at: a.at, by: a.by }));
  const stale = validStale(r.stale);
  if (!proposals.length && !Object.keys(skipped).length && !applied.length && !stale) return undefined;
  return {
    at: isStr(r.at) ? r.at : '', proposals: proposals.slice(0, PROPOSALS_MAX),
    ...(Object.keys(skipped).length ? { skipped } : {}), ...(applied.length ? { applied: applied.slice(0, APPLIED_MAX) } : {}), ...(stale ? { stale } : {}),
  };
}

/** He kept this pair apart and both cards still read as they did then. Pure. */
export function skippedStands(m: Pick<OrganizeMerges, 'skipped'> | undefined, key: string, sig: string): boolean {
  return m?.skipped?.[key]?.sig === sig;
}

/** The record with a new run's proposals in place of the last ones; everything else it keeps stays. Pure. */
export function withProposals(m: OrganizeMerges | undefined, proposals: readonly StoredProposal[], at: string): OrganizeMerges {
  return { ...m, at, proposals: proposals.slice(0, PROPOSALS_MAX) };
}

/** The record without the proposal of this pair (he applied it, or skipped it). Pure. */
export function withoutProposal(m: OrganizeMerges | undefined, key: string): OrganizeMerges | undefined {
  if (!m) return m;
  return { ...m, proposals: m.proposals.filter((p) => p.key !== key) };
}

/** The record with this pair kept apart, its proposal gone; the oldest skips past SKIPPED_MAX are dropped. Pure. */
export function withSkipped(m: OrganizeMerges | undefined, key: string, skip: SkippedPair): OrganizeMerges {
  const rows = Object.entries({ ...(m?.skipped ?? {}), [key]: skip }).sort(([, a], [, b]) => b.at.localeCompare(a.at)).slice(0, SKIPPED_MAX);
  return { ...m, at: m?.at ?? skip.at, proposals: (m?.proposals ?? []).filter((p) => p.key !== key), skipped: Object.fromEntries(rows) };
}

/** The record with this merge applied, newest first, its proposal gone; the oldest past APPLIED_MAX are dropped. Pure. */
export function withApplied(m: OrganizeMerges | undefined, key: string, merge: AppliedMerge): OrganizeMerges {
  const applied = [merge, ...(m?.applied ?? []).filter((a) => !(a.from === merge.from && a.into === merge.into))].slice(0, APPLIED_MAX);
  return { ...m, at: m?.at ?? merge.at, proposals: (m?.proposals ?? []).filter((p) => p.key !== key), applied };
}

/** The record without this applied merge (it was split back). Pure. */
export function withoutApplied(m: OrganizeMerges | undefined, from: string, into: string): OrganizeMerges | undefined {
  if (!m?.applied) return m;
  const { applied: _a, ...rest } = m;
  const left = m.applied.filter((a) => !(a.from === from && a.into === into));
  return left.length ? { ...rest, applied: left } : rest;
}

/** The record with the stale action's record changed; everything else it keeps stays. Pure. */
export function withStale(m: OrganizeMerges | undefined, stale: StaleRecord | undefined, at: string): OrganizeMerges | undefined {
  const { stale: _s, ...rest } = m ?? { at, proposals: [] };
  if (stale) return { ...rest, stale };
  return m ? rest : undefined;
}

/** A proposal as he reads it (no key, signature or time). Pure. */
export function shownProposal(p: StoredProposal): MergeProposal {
  return { from: p.from, into: p.into, sure: p.sure, why: p.why, keeps: p.keeps };
}

/** The model's line for one pair: how sure, why one subject, what he keeps (the two after the word, split at " | "). Pure. */
export function readPairLine(word: string, reason: string): { verdict: 'sure' | 'unsure' | 'different'; why: string; keeps: string } {
  const [why = '', keeps = ''] = reason.split('|').map((s) => line(s));
  const w = word.toUpperCase();
  return { verdict: w === 'SURE' ? 'sure' : w === 'DIFFERENT' ? 'different' : 'unsure', why, keeps };
}
