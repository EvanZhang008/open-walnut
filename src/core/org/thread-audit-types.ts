/**
 * What the thread audit keeps per node (thread-audit-store.ts writes it; thread-audit-rules.ts,
 * thread-audit-meaning.ts and thread-audit-whole.ts judge it), apart from the store and the judges.
 */
import type { OrganizeMerges } from './organize/merge-record.js';
import type { DupHow, DupReason, DupSource } from './thread-dup-words.js';

export const AUDIT_KINDS = ['repeat', 'unasked', 'offcard', 'stale', 'thin'] as const;
export type AuditKind = typeof AUDIT_KINDS[number];

export interface AuditCard { id: string; title: string; state: string; taskId: string; taskTitle?: string }

export type PairVerdict = 'same' | 'different' | 'unsure';

export interface NodeAudit {
  /** What the retired thread check told the node, by finding key. `on`: a repeat's thread ids that are the node's own. */
  told: Record<string, { kind: AuditKind; at: string; on?: string[] }>;
  judged: Record<string, JudgedPair>;
  /** Its last proposal by meaning (thread-audit-meaning.ts): no new call while its cards read the same. */
  proposal?: MeaningProposal;
  /** The Organize key's merge proposals for this node and the pairs he kept apart (organize/merge-record.ts; read with validMerges). An older release keeps it as it is. */
  organize?: OrganizeMerges;
  /** Per card waiting on him: whether it carries what it refers to, kept by its signature (thread-audit-whole.ts). */
  whole?: Record<string, WholeMark>;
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
   * The node opened the second card apart on purpose after the check refused it (thread_create's
   * separate_reason, experiment threads_card_check): the pair is told and merged by no check while
   * both cards read as `sig` (sha1 of thread-audit-rules.ts pairSigEither, either side first).
   */
  apart?: { sig: string; at: string; by: string; reason: string };
}

/** What came of a judged pair, and when: one card now (by Walnut or by the node, `into`), told to the node, or left, with why. */
export interface DupOutcome { how: DupHow; at: string; by?: 'walnut' | 'node'; into?: string; code?: DupReason; detail?: string }

/** The last proposal of a node: what its cards read as (`sig`), when, and the pairs it made (thread ids). */
export interface MeaningProposal { sig: string; at: string; pairs: Array<[string, string]> }

/** One card's kept verdict: its signature, when, and what it refers to that is not on it (none: whole). */
export interface WholeMark { sig: string; at: string; missing?: string }
