/**
 * Transfer a task to another engine or host, and read or edit what Walnut has
 * learned about a host (server: src/web/routes/transfer-v1.ts).
 */
import { ApiError, apiGet, apiPatch, apiPost } from './client';

/** This machine, as the transfer routes name it. */
export const LOCAL_HOST = '__local__';

export type HostKind = 'laptop' | 'public-cloud-vm' | 'private-cloud-vm' | 'dev-box' | 'unknown';
export type TransferMode = 'carry' | 'brief';

export interface TransferSource {
  sessionId: string;
  engine: string;
  host: string;
  cwd: string | null;
  /** The source session's launch settings: the new session's defaults. */
  model?: string | null;
  /** The model the source runs on (names "Auto" when `model` is the CLI's 'default'). */
  runningModel?: string | null;
  effort?: string | null;
  permissionMode?: string | null;
  /** It is answering now: a new session stops that turn. Absent: not, or an older server. */
  running?: true;
}

export interface TransferOptions {
  taskId: string;
  source: TransferSource | null;
  engines: { id: string; displayName: string }[];
  /** `connected: false`: not connected now, so it cannot be picked (absent: it is, or nothing is known against it). `asking`: it is being asked about its engines. */
  hosts: { alias: string; label?: string; kind: HostKind | string; probedAt: string | null; connected?: false; asking?: true }[];
  options: { engine: string; host: string; blockedReason?: string }[];
  /** A machine is being asked about its engines behind this answer: read it once more in a moment. */
  asking?: true;
  /** How the conversation goes when the person picks no way; absent on an older server: carry. */
  defaultMode?: TransferMode;
}

export interface TransferBody {
  engine?: string;
  host?: string;
  cwd?: string;
  mode?: TransferMode;
  model?: string;
  effort?: string;
  permission_mode?: string;
  message?: string;
}

export interface TransferResult {
  taskId: string;
  title: string;
  sessionId?: string;
  sourceTaskId: string;
  sourceCompleted: boolean;
  /** The work stayed in the same task (every transfer since 2026-12-18): `taskId` is the task's own. */
  sameTask?: true;
  switchState?: 'pending' | 'switching' | 'done';
  history: 'brief' | 'carried' | 'resumed' | 'live';
  target: { engine: string; host: string; cwd: string; model?: string; effort?: string; permissionMode?: string };
  transcriptPath?: string;
}

export interface HostProbe {
  os?: { prettyName?: string; platform?: string; release?: string };
  arch?: string;
  cpus?: number;
  memBytes?: number;
  home?: string;
  diskFreeBytes?: number;
  tools?: Record<string, string | null>;
  cloud?: unknown;
  proxyEnv?: unknown;
  internet?: unknown;
  uptimeSec?: number;
  probedAt?: string;
}

export interface HostProfile {
  host: string;
  kind: HostKind | string;
  kindReasons?: string[];
  kindSetByUser?: boolean;
  userNote?: string;
  probed?: HostProbe;
  observed?: {
    repoPaths?: Record<string, { path: string; at: string }>;
    reaches?: Record<string, { ok: boolean; at: string; error?: string }>;
  };
  /** Walnut's own description of the host, from the sessions that ran there. */
  learned?: { summary: string; sessionCount: number; at: string };
  updatedAt?: string;
}

export function fetchTransferOptions(taskId: string): Promise<TransferOptions> {
  return apiGet<TransferOptions>(`/api/v1/tasks/${encodeURIComponent(taskId)}/transfer-options`);
}

/** Packing and copying a workspace can take minutes, so the server runs a transfer
 *  as a job: POST waits a few seconds, then answers 202 with its id, and the
 *  client reads it back with short GETs (no request holds a connection for long). */
const POST_WAIT_MS = 3_000;
const POLL_EVERY_MS = 2_000;
/** Give up watching (the transfer keeps running on the server) after this long. */
export const TRANSFER_TIMEOUT_MS = 15 * 60_000;

type TransferAnswer = (TransferResult & { state?: 'done' }) | { state: 'running'; transferId: string; checking?: boolean };

/**
 * `onTaken`: Walnut took it and works on it, so the line over the task's message box tells the rest. Not while it still
 * asks the target whether it is there (`checking`): that line says nothing yet, and a refusal belongs in the window.
 */
export async function transferTask(taskId: string, body: TransferBody, onTaken?: () => void): Promise<TransferResult> {
  // A refused transfer is a designed answer (409 engine_host_unsupported, 400 bad_cwd).
  const quiet = { quietStatuses: [400, 404, 409] };
  let answer = await apiPost<TransferAnswer>(`/api/v1/tasks/${encodeURIComponent(taskId)}/transfer`,
    { ...body, wait_ms: POST_WAIT_MS }, { timeoutMs: POST_WAIT_MS + 15_000, ...quiet });
  const deadline = Date.now() + TRANSFER_TIMEOUT_MS;
  let told = false;
  while (answer.state === 'running') {
    if (!told && !answer.checking) { told = true; onTaken?.(); }
    if (Date.now() > deadline) throw new DOMException('transfer still running', 'TimeoutError');
    await new Promise((r) => setTimeout(r, POLL_EVERY_MS));
    const { transferId, checking } = answer;
    answer = await apiGet<TransferAnswer>(`/api/v1/transfers/${encodeURIComponent(transferId)}`, undefined, { timeoutMs: 15_000, ...quiet })
      .catch((err: unknown) => {
        if (err instanceof ApiError) throw err;
        // No answer (Walnut is restarting, the link dropped): asked again. The job is still there, or Walnut says it is not.
        return { state: 'running' as const, transferId, checking };
      });
  }
  return answer as TransferResult;
}

export function fetchHostProfile(host: string): Promise<{ profile: HostProfile; summary: string }> {
  return apiGet(`/api/v1/hosts/${encodeURIComponent(host)}/profile`);
}

export function updateHostProfile(
  host: string,
  body: { kind?: HostKind | null; user_note?: string; refresh?: true },
): Promise<{ profile: HostProfile }> {
  // A probe goes out to the host and back.
  return apiPatch(`/api/v1/hosts/${encodeURIComponent(host)}/profile`, body, { timeoutMs: body.refresh ? 60_000 : 15_000 });
}
