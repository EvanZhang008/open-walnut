/**
 * Organize on one node's Threads (experiment threads_organize; src/web/routes/org-organize-v1.ts):
 * the four actions behind the key at the top of the list, their prompts and the merges to undo.
 * No call here changes a card or marks anything read: `runOrganize` asks the agents that keep the cards,
 * once per `run` id, and what they then do comes with the node's next read of its threads.
 */
import { apiDelete, apiGet, apiPost, apiPut } from './client';
import { ApiError } from './api-error';
import { errorBodyCode } from './coming-back-codes';
import type { OrganizeActionId, OrganizeAsk } from '../../../src/core/org/organize/types';

export type { OrganizeActionId, OrganizeAsk };

/** The prompt in force for one action: his version when he saved one (with when and by whom), else Walnut's default. */
export interface OrganizePrompt { text: string; default: string; overridden: boolean; at?: string; by?: string }

/** One action as the menu reads it: its words, what the server never lets it do, and its prompt. */
export interface OrganizeActionRow {
  id: OrganizeActionId;
  name: string;
  line: string;
  never: string[];
  prompt: string;
  default: string;
  overridden: boolean;
  at?: string;
  by?: string;
}

/** How many agents and cards one press would reach; `unreached`: cards no agent takes now (no session, or one a person stopped). */
export interface OrganizeCount { agents: number; cards: number; unreached: number; /** Cards whose agent was asked the same within the hour. */ asked?: number }

/** What a press of each action, and of all of them, would reach now. Nothing written, nothing sent. */
export type OrganizePreview = Record<OrganizeAsk, OrganizeCount> & {
  /** A count was cut short by the preview's deadline: it answers what it had. */
  partial?: boolean;
  /** Who a press would reach, by name. */
  who?: { [K in OrganizeAsk]?: OrganizeWho };
};

/** The agents a request would go to and the tasks it would not reach, by their task's title; a few of each (the server's cap), the rest counted. */
export interface OrganizeWho {
  agents: Array<{ title: string; cards: number }>;
  more?: number;
  unreached: Array<{ title: string; cards: number; why: 'no_session' | 'stopped' }>;
  moreUnreached?: number;
}

/** One agent a request went to (or was recorded for): its task, its session and how many cards it was asked about. */
export interface OrganizeAsked { task: string; title: string; session: string; cards: number }

/** What a press did (src/core/org/organize/ask-record.ts AskSent). */
export interface OrganizeSent {
  agents: number;
  cards: number;
  /** Tasks whose cards no agent takes now. */
  unreached: Array<{ task: string; title: string; cards: number; why: 'no_session' | 'stopped' }>;
  /** Requests of THIS press that were handed to their session. */
  sent: OrganizeAsked[];
  /** Requests of this press recorded as asked for which no hand-over was recorded (the server stopped in between): not sent again within the hour. */
  unsure?: OrganizeAsked[];
  /** Agents the request could not be handed to: not kept as asked, and the same run id again tries only these. */
  failed: Array<{ task: string; title: string; error: string }>;
  at: string;
  /** Nothing went out now: this run id was sent before (this is its result), or every card was asked within the hour (then `sent` is empty: the rows of another press are never answered as this one's). */
  already?: true;
  /** Cards left out because their agent was asked about them within the hour. */
  askedBefore?: number;
  /** Whose Organize asked them within the hour, most cards first (`title` empty when unknown; it may be this node, by an earlier press). */
  askedBy?: Array<{ node: string; title: string; cards: number }>;
}
/** `off`: Compact itself is switched off, nobody was asked. */
export type OrganizeResult = OrganizeSent | { off: 'threads_compact' };

/** A merge on this node that can still be undone: the thread that went (`from`, by the title it had) and the one kept. */
export interface OrganizeMerged { from: string; into: string; title: string; intoTitle: string; at: string }

/** Statuses a call answers on purpose (off, refused, not this server): said in the page's own words, never a console error. */
const QUIET = { quietStatuses: [400, 404, 409, 501] };
/** The requests go out one after another, each to a session that may be on another host. */
const RUN_MS = 120_000;

/** A prefix every call below completes (it ends in `/`, which tests/web/api-v1-callers-exist.test.ts reads as one). */
const BASE = '/api/v1/org/organize/';

export async function fetchOrganizeActions(): Promise<OrganizeActionRow[]> {
  return (await apiGet<{ actions: OrganizeActionRow[] }>(`${BASE}actions`, undefined, QUIET)).actions ?? [];
}

export async function fetchOrganizePreview(node: string): Promise<OrganizePreview> {
  return apiGet<OrganizePreview>(`${BASE}preview`, { node }, QUIET);
}

/** Ask the agents of `node` for one action, or for all of them in one message each. `run`: the id of the press. */
export async function runOrganize(node: string, action: OrganizeAsk, run: string): Promise<OrganizeResult> {
  return (await apiPost<{ result: OrganizeResult }>(`${BASE}run`, { node, action, run }, { ...QUIET, timeoutMs: RUN_MS })).result;
}

/** The node's merges an Undo still takes back, newest first. */
export async function fetchOrganizeMerges(node: string): Promise<OrganizeMerged[]> {
  return (await apiGet<{ merged?: OrganizeMerged[] }>(`${BASE}merges`, { node }, QUIET)).merged ?? [];
}

/** Save his version of one action's prompt (the default again restores the default; the page never sends an empty text). */
export async function saveOrganizePrompt(id: OrganizeActionId, text: string): Promise<OrganizePrompt> {
  return (await apiPut<{ prompt: OrganizePrompt }>(`${BASE}prompts/${encodeURIComponent(id)}`, { text }, QUIET)).prompt;
}

export async function resetOrganizePrompt(id: OrganizeActionId): Promise<OrganizePrompt> {
  return (await apiDelete<{ prompt: OrganizePrompt }>(`${BASE}prompts/${encodeURIComponent(id)}`, QUIET)).prompt;
}

/**
 * The send's record could not be written before the first request left (503 `not_recorded`): the
 * server answered, nothing was sent, and the same run id may be pressed again. Pure.
 */
export function organizeNotRecorded(err: unknown): boolean {
  return err instanceof ApiError && err.status === 503 && errorBodyCode(err.body) === 'not_recorded';
}

/** The server was not reached at all (no answer, or a proxy's 502 to 504). Pure. */
export function organizeUnreached(err: unknown): boolean {
  if (organizeNotRecorded(err)) return false;
  return !(err instanceof ApiError) || err.status === 0 || err.status === 502 || err.status === 503 || err.status === 504;
}

/** The server's own sentence for an answer it refused (any 4xx with words), or null when it gave none. Pure. */
export function organizeServerWords(err: unknown): string | null {
  if (!(err instanceof ApiError) || organizeUnreached(err)) return null;
  const words = err.message?.trim();
  return words ? words : null;
}
