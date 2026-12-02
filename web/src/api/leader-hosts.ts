/**
 * The switchable leader in Settings > Remote Hosts (GET /api/leader-hosts, server: src/web/routes/leader-hosts.ts and
 * src/core/leader/switch/hosts-view.ts). Facts only; the words are leader-hosts-model.ts's.
 */
import { apiGet, apiPost } from './client';

export type ReadinessKey = 'permit' | 'witnesses-here' | 'copy' | 'witnesses-there' | 'run' | 'caught-up' | 'sessions' | 'way-back' | 'other';
export type ReadinessState = 'checking' | 'ready' | 'refused' | 'not-yet' | 'waits';

export interface ReadinessFacts {
  permitState?: string;
  answered?: number;
  of?: number;
  need?: number;
  naming?: number;
  alone?: number;
  landedAgoS?: number | null;
  drift?: number;
  freeBytes?: number | null;
  needBytes?: number;
  version?: string;
  ourVersion?: string;
  catchUpMs?: number;
  budgetMs?: number;
  windowMs?: number;
  moves?: number;
  liveTurns?: number;
  liveIdle?: number;
  ends?: Array<{ title: string; why: string }>;
  relayNeeded?: boolean;
  relayCommit?: boolean;
  oldMachine?: string;
}

export interface ReadinessRow { key: ReadinessKey; state: ReadinessState; facts?: ReadinessFacts; why?: string }

export interface ReadinessCheck {
  id: string;
  host: string;
  machine: string;
  startedAt: number;
  finishedAt?: number;
  rows: ReadinessRow[];
  verdict?: 'ready' | 'one-way' | 'refused';
}

export interface CopyFacts {
  host: string | null;
  dir: string;
  held?: { batch: number; takenAt: string } | null;
  underWay?: { since: number; stagedBytes?: number; sentBytes?: number; applying?: boolean };
  lastFailure?: { at: number; reason: string };
  unreachable?: boolean;
  landedAt?: number;
  behindS: number | null;
}

export interface WitnessFacts {
  answered: number;
  of: number;
  need: number;
  naming: number;
  unconfirmed: Array<{ id: string; since: number | null }>;
  at: number;
  error?: string;
}

export interface WitnessPlace { id: string; host?: string; here?: boolean; doorHost?: string; relays?: number }

export interface HostRole { machine?: string; role: 'standby' | null; switchTarget: boolean }

export interface LeaderHostsFacts {
  on: boolean;
  canAct?: boolean;
  at?: number;
  section?: { ok: boolean; problem?: string; relayCommit: boolean; takeover: { afterS: number; maxBehindS: number } | null };
  here?: { machine: string | null; name: string; leads: boolean; permit: { state: string; mayAct: boolean; remainingMs: number } | null };
  standby?: CopyFacts | null;
  witnesses?: WitnessFacts | null;
  witnessPlaces?: WitnessPlace[];
  hosts?: Record<string, HostRole>;
  check?: ReadinessCheck | null;
}

export function fetchLeaderHosts(): Promise<LeaderHostsFacts> {
  // An older server has no such route: 404 is expected there, not an error to log.
  return apiGet<LeaderHostsFacts>('/api/leader-hosts', undefined, { timeoutMs: 15_000, quietStatuses: [404], priority: 'low' });
}

export function startLeaderCheck(host: string): Promise<{ check: ReadinessCheck }> {
  return apiPost<{ check: ReadinessCheck }>('/api/leader-hosts/check', { host });
}

export function fetchLeaderCheck(): Promise<{ check: ReadinessCheck | null }> {
  return apiGet<{ check: ReadinessCheck | null }>('/api/leader-hosts/check', undefined, { timeoutMs: 10_000, priority: 'low' });
}
