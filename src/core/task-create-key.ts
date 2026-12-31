/**
 * A keyed create (task_create `idempotency_key`): the id its task gets and the mark its row keeps, by
 * pure functions alone, so whoever makes the task makes the same one: the primary's create route
 * (task-create-idempotency.ts) and a host's own server while the primary is away
 * (replica/write-port.ts), whose record the primary's drain then meets by the same id and mark
 * (offline-merge/apply-v2.ts). The task row is the ledger; there is no other.
 *
 * A row's id and mark say nothing of who asked: every host with a copy of the task reads both. So a
 * host's record carries the key itself, and only a key that gives both proves it asked (provenCreateMark).
 * The key goes to nobody else: in that host's own journal and on its way to the primary, never in a row,
 * an answer, a log or a letter.
 */
import { createHash } from 'node:crypto';

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

export function fingerprint(value: unknown): string { return createHash('sha256').update(stableJson(value)).digest('hex'); }

/** The id of the one task a key makes, wherever it is made. */
export function taskIdForKey(key: string): string {
  const hex = fingerprint(`task-create:${key}`);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function validateIdempotencyKey(key: unknown): void {
  if (typeof key !== 'string' || !key.trim() || key.length > 1024 || /[\u0000-\u001f\u007f]/.test(key)) throw new Error('idempotency_key must be a non-empty string of at most 1024 characters');
}

/** A mail's key: its payload is the task's own text alone, so what else such a create asks (`local`) is no part of it. */
export function isMailSourceKey(key: string): boolean { return key.startsWith('mail-source:'); }

/** The body of a create request as its key's payload: what the caller asked, without what may differ on a retry. */
export function createPayloadOf(body: Record<string, unknown>): Record<string, unknown> {
  // confirm_new and new_reason are retired and ignored: an older caller's retry with them reuses its task.
  const { confirm_new: _confirm, new_reason: _reason, ...payload } = body;
  // A `@tag` host (host-select.ts) is the ask; the host it picked may differ on a retry.
  if (typeof payload.launch_host_asked === 'string') delete payload.launch_host;
  return payload;
}

/** What a keyed task's row keeps (`created_by_op`): its key and its payload, both as fingerprints. */
export function createdByKey(key: string, payload: unknown, text: { title: string; project?: string; description?: string; tags?: string[] }): string {
  const said = isMailSourceKey(key) ? { title: text.title, project: text.project ?? '', description: text.description ?? '', tags: text.tags ?? [] } : payload;
  return `idempotent:${fingerprint(key)}:${fingerprint(said)}`;
}

const CREATED_BY_KEY_RE = /^idempotent:[0-9a-f]{64}:[0-9a-f]{64}$/;

/** Whether a row's or a record's mark is a keyed create's. */
export function isCreatedByKey(op: unknown): op is string { return typeof op === 'string' && CREATED_BY_KEY_RE.test(op); }

/**
 * The mark of a host's `task-create` record, when the record's own key gives both it and the id it names;
 * else undefined: the record is a create like any other, with no right to a task that key made.
 */
export function provenCreateMark(record: object): string | undefined {
  const { taskId, createdByKey: mark, createKey: key } = record as { taskId?: unknown; createdByKey?: unknown; createKey?: unknown };
  if (!isCreatedByKey(mark) || typeof key !== 'string') return undefined;
  return taskIdForKey(key) === taskId && mark.startsWith(`idempotent:${fingerprint(key)}:`) ? mark : undefined;
}

/** The words of a key asked again with another payload, wherever it is asked. */
export const KEY_CONFLICT_WORDS = 'This idempotency key already has a different create payload';
