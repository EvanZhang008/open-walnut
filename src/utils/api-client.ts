/**
 * Thin HTTP client for the local server's `/api/v1` facade — the CLI's ONLY
 * data path.
 *
 * WHY: the CLI used to import core/task-manager and write SQLite from its own
 * process, which made it a SECOND WRITER alongside the running server (proven
 * mutual-deletion hazard: two processes each holding a stale in-memory store
 * delete each other's rows). Now every command talks HTTP to the server, which
 * is the single writer. Localhost requests bypass auth (web/middleware/auth.ts),
 * so no token plumbing is needed.
 *
 * Rollback lever: `WALNUT_CLI_DIRECT=1` makes each converted command run its
 * original in-process code path (`runXxxDirect`).
 */

import { TEST_RUN_HEADER, parseTestRunLabel } from '../core/test-run.js';
import { defaultAddressNote, walnutApiTarget } from '../lib/self-api-root.js';
import { callerHeaders } from '../lib/caller-name.js';

/** A CLI command must never hang on a wedged server — fail fast and say why. */
const REQUEST_TIMEOUT_MS = 10_000;

/** Per-request override for known-slow endpoints (semantic search cold-starts
 *  the embedding model — measured >10s on first query, 2-4s warm). 10s default
 *  turned "search is warming up" into "search is broken". */
export interface ApiRequestOptions {
  timeoutMs?: number;
}

/** Server the CLI talks to: OPEN_WALNUT_API_URL, else the default (self-api-root.ts walnutApiTarget). */
export function apiBaseUrl(): string {
  return walnutApiTarget({ ownServer: false }).root;
}

/** Why a session with no address sends these commands nowhere (request() below). */
const NO_ADDRESS_REASON = 'this session, check or run was given no OPEN_WALNUT_API_URL, so nothing was sent to the default address, which may be another Walnut\'s; use `walnut tools call <op>`, which goes through this host\'s Walnut server';

/** The server answered, but with an error status. Carries its message verbatim. */
export class ApiClientError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

/** No usable server at all: connection refused, DNS failure, or no reply in time. */
export class ApiUnreachableError extends Error {
  constructor(
    public readonly baseUrl: string,
    public readonly reason: string,
  ) {
    super(`Cannot reach the Open Walnut server at ${baseUrl}${defaultAddressNote(baseUrl)} (${reason})`);
    this.name = 'ApiUnreachableError';
  }
}

async function request<T>(method: string, path: string, body?: unknown, opts?: ApiRequestOptions): Promise<T> {
  const base = apiBaseUrl();
  // A session its Walnut named no address for, or a check of a service set's Walnut
  // (tools-daemon-fallback.ts sessionWithoutAddress, checkWithoutAddress): the default port may be
  // another Walnut, so these commands send nothing there. `walnut tools call` reaches the caller's
  // own Walnut through its host daemon.
  const { defaultAddressNotOurs } = await import('../commands/tools-daemon-fallback.js');
  if (defaultAddressNotOurs(process.env)) {
    throw new ApiUnreachableError(base, NO_ADDRESS_REASON);
  }
  const timeoutMs = opts?.timeoutMs ?? REQUEST_TIMEOUT_MS;
  // `WALNUT_TEST_RUN=<label>` makes this CLI's writes test objects (src/core/test-run.ts).
  const testRun = parseTestRunLabel(process.env.WALNUT_TEST_RUN);
  const headers: Record<string, string> = {
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(testRun ? { [TEST_RUN_HEADER]: testRun } : {}),
    // Which program asks, for the server's request log (lib/caller-name.ts): the CLI, for its session's task.
    ...callerHeaders(),
  };
  let res: Response;
  try {
    res = await fetch(base + path, {
      method,
      ...(Object.keys(headers).length ? { headers } : {}),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    // fetch only rejects for transport-level failures (refused/DNS/abort) —
    // every HTTP status, including 5xx, resolves. So this branch always means
    // "there is no server answering here".
    const name = (err as { name?: string } | undefined)?.name;
    const reason = name === 'TimeoutError' || name === 'AbortError'
      ? `no response within ${timeoutMs / 1000}s`
      : 'connection refused';
    throw new ApiUnreachableError(base, reason);
  }

  const text = res.status === 204 ? '' : await res.text();
  let parsed: unknown;
  if (text) {
    try { parsed = JSON.parse(text); } catch { parsed = undefined; }
  }

  if (!res.ok) {
    // v1 shape: { error: { code, message } }. Older internal routes use
    // { error: "message" } — accept both so a message always reaches the user.
    const raw = (parsed as { error?: unknown } | undefined)?.error;
    let message = `HTTP ${res.status}`;
    let code = 'http_error';
    if (typeof raw === 'string' && raw) {
      message = raw;
    } else if (raw && typeof raw === 'object') {
      const obj = raw as { code?: unknown; message?: unknown };
      if (typeof obj.message === 'string' && obj.message) message = obj.message;
      if (typeof obj.code === 'string' && obj.code) code = obj.code;
    }
    throw new ApiClientError(message, res.status, code);
  }

  return parsed as T;
}

export function apiGet<T>(path: string, opts?: ApiRequestOptions): Promise<T> {
  return request<T>('GET', path, undefined, opts);
}

export function apiPost<T>(path: string, body?: unknown, opts?: ApiRequestOptions): Promise<T> {
  return request<T>('POST', path, body ?? {}, opts);
}

export function apiPatch<T>(path: string, body: unknown): Promise<T> {
  return request<T>('PATCH', path, body);
}

export function apiDelete<T>(path: string): Promise<T> {
  return request<T>('DELETE', path);
}

/**
 * Print ONE friendly line for an API failure and set exit code 1. Shared by
 * every converted command so the "server isn't running" message is identical
 * everywhere (and can never drift into a stack trace).
 */
export function reportApiError(err: unknown, globals: { json?: boolean }): void {
  const message = err instanceof ApiUnreachableError
    ? err.reason === NO_ADDRESS_REASON
      ? `Open Walnut: ${NO_ADDRESS_REASON}.`
      : `Open Walnut server is not running at ${err.baseUrl}${defaultAddressNote(err.baseUrl)} — start it with: open-walnut web`
    : err instanceof Error ? err.message : String(err);

  if (globals.json) {
    // Lazy import keeps this module free of CLI-presentation deps at load time.
    console.log(JSON.stringify({ error: message }, null, 2));
  } else {
    console.error(message);
  }
  process.exitCode = 1;
}
