/**
 * The words of a start waiting for room on a host, as the server writes them (src/core/user-status.ts
 * queuedWaitingOn; tests/web/start-queue-words.test.ts keeps the two the same). The web reads the
 * server's status first and these only for a status not derived yet.
 */
export function startQueueWords(q: { host?: string; reason?: string }): string {
  // A start that asked for what a machine has (`@ios`) waits for one that has it to come back.
  if (q.host?.startsWith('@')) return `Waiting for a machine with ${q.host.slice(1).split('+').join(' and ')}${q.reason ? ` (${q.reason})` : ''}: Walnut starts it automatically when one is back`;
  const host = !q.host ? 'a host' : q.host === '__local__' ? 'this Mac' : q.host;
  return `Waiting for a free slot on ${host}${q.reason ? ` (${q.reason})` : ''}: Walnut starts it automatically when there is room`;
}
