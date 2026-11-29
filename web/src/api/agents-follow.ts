/**
 * The org nodes' move to a new leader after a switch (server: src/core/org/agents-follow.ts, route
 * src/web/routes/agents-follow.ts), read by Settings > Phones & Cloud's "Agent move progress" card.
 * The shapes mirror the server's record; every field added after the first version is optional, and a
 * reader takes a missing one as "not known".
 */
import { apiGet, apiPost } from './client';

export type FollowState = 'queued' | 'waiting' | 'moving' | 'moved' | 'stayed';
export type FollowOutcome = 'not_moved' | 'no_move' | 'not_known';
export type FollowWait = 'link' | 'turn' | 'retry' | 'read';
export type StayedKind = 'memory' | 'transcript' | 'subagents' | 'tasks' | 'plan' | 'picture' | 'scheduled' | 'rest';

export interface FollowNode {
  taskId: string;
  title: string;
  state: FollowState;
  at: string;
  tries: number;
  reads?: number;
  why?: string;
  wait?: FollowWait;
  outcome?: FollowOutcome;
  errorCode?: string;
  oldStopped?: boolean;
  host?: string;
  session?: 'continued' | 'text';
  records?: { memory: number; missed: string[]; stayed?: Array<{ kind: StayedKind; name?: string }> };
  recordsNotCarried?: 'host_lost';
}

export interface FollowRecord {
  switchId: string;
  oldMachine: string;
  takeover?: boolean;
  startedAt: string;
  doneAt?: string;
  nodes: FollowNode[];
}

/** The switch this machine was promoted by (promoted.json). */
export interface CurrentSwitch {
  switchId: string;
  state?: string;
  from?: string;
  to?: string;
  oldMachineHost?: string;
  at?: string;
}

export interface AgentsFollowAnswer {
  follow: FollowRecord | null;
  /** A record is there that could not be read. */
  error?: string;
  current: CurrentSwitch | null;
  /** This machine (a server before it answered `here` names none). */
  here?: { mac: boolean; name: string };
}

export function fetchAgentsFollow(): Promise<AgentsFollowAnswer> {
  // 404: a server without the route, or with neither the permit nor the experiment: no card, never an error.
  return apiGet<AgentsFollowAnswer>('/api/leader/agents-follow', undefined, { timeoutMs: 10_000, quietStatuses: [404], priority: 'low' });
}

/** Five minutes of reads that failed, said once to Walnut Health (the server logs it as an error; no popup). */
export function reportAgentsFollowUnread(body: { switchId: string; since: string; why: string }): Promise<unknown> {
  return apiPost('/api/leader/agents-follow/unread', body, { timeoutMs: 10_000, quietStatuses: [404], background: true });
}
