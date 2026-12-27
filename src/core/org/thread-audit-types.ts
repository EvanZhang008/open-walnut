/**
 * What the thread audit keeps per node (thread-audit-store.ts writes it; thread-audit-rules.ts
 * and thread-audit-meaning.ts judge it), apart from the store and the judges.
 */
import type { OrganizeMerges } from './organize/merge-record.js';
import type { DupHow, DupReason, DupSource } from './thread-dup-words.js';

export interface AuditCard { id: string; title: string; state: string; taskId: string; taskTitle?: string }

export type PairVerdict = 'same' | 'different' | 'unsure';

export interface NodeAudit {
  judged: Record<string, JudgedPair>;
  /** Its last proposal by meaning (thread-audit-meaning.ts): no new call while its cards read the same. */
  proposal?: MeaningProposal;
  /** The Organize key's merge proposals for this node and the pairs he kept apart (organize/merge-record.ts; read with validMerges). An older release keeps it as it is. */
  organize?: OrganizeMerges;
  /**
   * When the newest judged pair the JUDGED_MAX cap dropped was judged (trimAudit). Absent (an older
   * file): nothing dropped.
   */
  judgedDroppedAt?: string;
}

/**
 * One pair the judge read. verdict, sig, at and reason are what every release reads (the verdict
 * cache); the rest is the record (2026-11-29), each field optional so an older file reads as before
 * and an older release keeps them as they are.
 */
export interface JudgedPair {
  verdict: PairVerdict;
  sig: string;
  at: string;
  reason?: string;
  /** Both cards as they were when judged: `a` the node's own. */
  cards?: [AuditCard, AuditCard];
  /** What nominated the pair. */
  by?: DupSource;
  outcome?: DupOutcome;
  /**
   * An older row: the node opened the second card apart on purpose (the card check, removed 2026-12-26): the pair is told and merged by no check while
   * both cards read as `sig` (sha1 of thread-audit-rules.ts pairSigEither, either side first).
   */
  apart?: { sig: string; at: string; by: string; reason: string };
}

/** What came of a judged pair, and when: one card now (by Walnut or by the node, `into`), told to the node, or left, with why. */
export interface DupOutcome { how: DupHow; at: string; by?: 'walnut' | 'node'; into?: string; code?: DupReason; detail?: string }

/** The last proposal of a node: what its cards read as (`sig`), when, and the pairs it made (thread ids). */
export interface MeaningProposal { sig: string; at: string; pairs: Array<[string, string]> }
