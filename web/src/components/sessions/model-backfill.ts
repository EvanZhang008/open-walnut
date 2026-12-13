/**
 * The model a session panel shows for a record it holds without one. Quick start seeds the record
 * model-less (Auto) and returns before the CLI's init writes the real model; an idle launch (an
 * empty first message) has no turn whose result would bring it. Every session:status-changed
 * carries the record's model once it has one (session-tracker.ts emitSessionStatusChanged), and
 * the CLI's init emits one right after its model write (claude-code-session.ts), so the panel takes
 * it from the event and reads nothing.
 *
 * 2026-12-12 (task 9bceb9f2): the panel read its record again on status changes for the model,
 * three times on a first send under load (the send guard allows two:
 * tests/e2e/browser/app-responsiveness-budget.spec.ts); skipping `running` to save those made the
 * header wait for the turn's end, and an idle launch's `idle` after init went unread.
 */
export function withEventModel<T extends { model?: string }>(record: T | null, event: unknown): T | null {
  const model = (event as { model?: unknown } | null)?.model;
  if (!record || record.model || typeof model !== 'string' || !model) return record;
  return { ...record, model };
}
