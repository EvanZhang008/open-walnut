/**
 * Organize on one node's Threads (experiment threads_organize; src/web/routes/org-organize-v1.ts):
 * the four actions behind the key at the top of the list, their prompts and the merge proposals.
 * No call here marks anything read. Only `runOrganizeAction(node, 'stale', run)` sends anything to
 * an agent, and the same `run` id is sent once.
 *
 * The page draws its cards from the node's own read of its threads, never from these answers: an
 * answer says what a step did (for the result panel), the cards follow with the node's next read.
 */
import { apiDelete, apiGet, apiPost, apiPut } from './client';
import { ApiError } from './api-error';
import { errorBodyCode } from './coming-back-codes';
import type { ThreadsCompactRun } from './org-threads-compact';
import type { OrganizeActionId } from '../../../src/core/org/organize/types';
import type { MergeProposal } from '../../../src/core/org/organize/merge-record';

export type { OrganizeActionId, MergeProposal };

/** The prompt in force for one action: his version when he saved one (with when and by whom), else Walnut's default. */
export interface OrganizePrompt { text: string; default: string; overridden: boolean; at?: string; by?: string }

/** One action as the menu reads it: its words, what the server never lets it do, and its prompt. */
export interface OrganizeActionRow {
  id: OrganizeActionId;
  name: string;
  line: string;
  undo: 'each' | 'none';
  never: string[];
  prompt: string;
  default: string;
  overridden: boolean;
  at?: string;
  by?: string;
}

/** What a run of each action would touch now. No model call, nothing written, nothing sent. */
export interface OrganizePreview {
  compact: { threads: number; replies: number };
  close: { threads: number };
  merge: { pairs: number };
  /** `unreached`: stale cards no agent takes now (no session, or one a person stopped): a run names them, it does not ask. */
  stale: { agents: number; cards: number; unreached?: number };
  /** A count was cut short by the preview's deadline: it answers what it had. */
  partial?: boolean;
  /** Who a run of the action that asks agents would reach, by name (a server from before it names nobody). */
  who?: { stale?: OrganizeWho };
}

/** The agents a request would go to and the tasks it would not reach, by their task's title; a few of each (the server's cap), the rest counted. */
export interface OrganizeWho {
  agents: Array<{ title: string; cards: number }>;
  more?: number;
  unreached: Array<{ title: string; cards: number; why: 'no_session' | 'stopped' }>;
  moreUnreached?: number;
}

/** A thread a close step closed, or kept open, with its one line of why. `at` (a closed one): the close's time, which a Reopen names. */
export interface OrganizeCloseItem { thread: string; title: string; why: string; at?: string }

/** One agent a request went to (or was recorded for): its task, its session and how many cards it was asked about. */
export interface OrganizeAsked { task: string; title: string; session: string; cards: number }

/** What each action answers (src/core/org/organize/<id>.action.ts). */
export interface OrganizeResults {
  /** `off`: Compact itself is switched off, nothing was combined. */
  compact: ThreadsCompactRun | { off: 'threads_compact' };
  /**
   * `left`: threads the rule allows that the model did not get to in this run (the next run takes
   * them). `unreadable`: those of them whose read came back, twice, with an answer the server could
   * not read; when no read gave a reading, nothing was closed. `model` false with none unreadable:
   * no answer came back at all, and the rule alone closed them. `outdatedDropped`: closed threads
   * that carried an Outdated flag, which a Reopen does not bring back.
   */
  close: { closed: OrganizeCloseItem[]; kept: OrganizeCloseItem[]; left?: number; model?: boolean; unreadable?: number; outdatedDropped?: number };
  /** Proposals only: nothing merges until his Apply. `read`: the pairs the step read. */
  merge: { proposals: MergeProposal[]; read: number };
  stale: {
    agents: number;
    cards: number;
    /** Tasks whose stale cards no agent takes now. */
    unreached: Array<{ task: string; title: string; cards: number; why: 'no_session' | 'stopped' }>;
    /** Requests of THIS run that were handed to their session. */
    sent: OrganizeAsked[];
    /** Requests of this run recorded as asked for which no hand-over was recorded (the server stopped in between): not sent again within the hour. */
    unsure?: OrganizeAsked[];
    /** Agents the request could not be handed to: not kept as asked, and the same run id again tries only these. */
    failed: Array<{ task: string; title: string; error: string }>;
    at: string;
    /** Nothing went out now: this run id was sent before (this is its result), or every card was asked within the hour (then `sent` is empty: the rows of another run are never answered as this one's). */
    already?: true;
    /** Cards left out because their agent was asked about them within the hour. */
    askedBefore?: number;
    /** Whose Organize asked them within the hour, most cards first (`title` empty when unknown; it may be this node, by an earlier press). */
    askedBy?: Array<{ node: string; title: string; cards: number }>;
  };
}

/** A merge applied on this node that can still be split back: the thread that went (`from`, by the title it had) and the one kept. */
export interface OrganizeMerged { from: string; into: string; title: string; intoTitle: string; at: string }

/** The node's merges: the pairs proposed and not skipped, and the merges applied that Split back still undoes, newest first. */
export interface OrganizeMergeList { proposals: MergeProposal[]; merged: OrganizeMerged[] }

/** Statuses a call answers on purpose (off, refused, not this server): said in the page's own words, never a console error. */
const QUIET = { quietStatuses: [400, 404, 409, 501] };
/** A step reads with a model under the server's own caps (a compact up to 45 s, a merge read after a read by meaning). */
const RUN_MS = 120_000;

/** A prefix every call below completes (it ends in `/`, which tests/web/api-v1-callers-exist.test.ts reads as one). */
const BASE = '/api/v1/org/organize/';

export async function fetchOrganizeActions(): Promise<OrganizeActionRow[]> {
  return (await apiGet<{ actions: OrganizeActionRow[] }>(`${BASE}actions`, undefined, QUIET)).actions ?? [];
}

export async function fetchOrganizePreview(node: string): Promise<OrganizePreview> {
  return apiGet<OrganizePreview>(`${BASE}preview`, { node }, QUIET);
}

/** Run one action on `node`. `run`: the id of the press it belongs to (the action that sends requires it). */
export async function runOrganizeAction<A extends OrganizeActionId>(node: string, action: A, run: string): Promise<OrganizeResults[A]> {
  return (await apiPost<{ result: OrganizeResults[A] }>(`${BASE}run`, { node, action, run }, { ...QUIET, timeoutMs: RUN_MS })).result;
}

export async function fetchOrganizeMerges(node: string): Promise<OrganizeMergeList> {
  const got = await apiGet<Partial<OrganizeMergeList>>(`${BASE}merges`, { node }, QUIET);
  // A server from before `merged` lists the proposals alone.
  return { proposals: got.proposals ?? [], merged: got.merged ?? [] };
}

/** His Apply: `from` goes into `into`. Refused (409) when a rule no longer allows it; nothing is written then. */
export async function applyOrganizeMerge(node: string, from: string, into: string): Promise<void> {
  await apiPost(`${BASE}merges/apply`, { node, from, into }, QUIET);
}

/** His Skip: the pair is not proposed again while both cards read as they do now. */
export async function skipOrganizeMerge(node: string, from: string, into: string): Promise<void> {
  await apiPost(`${BASE}merges/skip`, { node, from, into }, QUIET);
}

/** Take an applied merge back: what `from` brought into `into` goes out again, into a thread of its own. */
export async function splitBackOrganizeMerge(node: string, from: string, into: string): Promise<void> {
  await apiPost(`${BASE}merges/split-back`, { node, from, into }, QUIET);
}

/**
 * Reopen a thread a run of Organize closed, through the server's own check: it reopens only while the
 * thread is still closed by Organize at `at` (the close's time, as the run's result holds it). Closed
 * again since by him or anyone, reopened, merged or moved: 409 `not_organize_close` with the
 * sentence to say, and nothing is written (organizeReopenRefusal).
 */
export async function reopenOrganizeClose(node: string, thread: string, at: string): Promise<void> {
  await apiPost(`${BASE}reopen`, { node, thread, at }, QUIET);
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

/** The server refused a Reopen: the thread is no longer closed by Organize as the run closed it (409 `not_organize_close`). Its sentence, or null for any other failure. Pure. */
export function organizeReopenRefusal(err: unknown): string | null {
  if (!(err instanceof ApiError) || err.status !== 409 || errorBodyCode(err.body) !== 'not_organize_close') return null;
  return err.message?.trim() || 'It is no longer closed by Organize: not reopened.';
}

/** One of the server's three rules refused a step (409 `organize_refused`): which rule, and its sentence. Null: any other failure. Pure. */
export function organizeRefusal(err: unknown): { rule: string; why: string } | null {
  if (!(err instanceof ApiError) || err.status !== 409 || errorBodyCode(err.body) !== 'organize_refused') return null;
  const b = err.body as { rule?: unknown; error?: { rule?: unknown } } | undefined;
  const rule = typeof b?.rule === 'string' ? b.rule : typeof b?.error?.rule === 'string' ? b.error.rule : '';
  return { rule, why: err.message };
}
