/**
 * This machine's process manager answering `ledger.scan` as the daemon does (daemon-changes.ts):
 * the same core, finding the transcript under the mocked CLAUDE_HOME without restoring an archived
 * session (which answers missing). The search ledger reads every session through it, this
 * machine's own included (src/core/search/session-ledger.ts).
 *
 * USAGE (hoisted, beside mockLocalDaemonReader):
 *   vi.mock('../../../src/providers/daemon-connection.js', async (orig) => ({
 *     ...(await orig<object>()),
 *     getConnectedDaemonConnection: (host: string) => host === '__local__' ? localLedgerConnection() : null,
 *   }));
 */
import { resolveJsonlPathHostLocal } from '../../src/providers/session-changes-core.js';
import { ledgerCursorArg, ledgerStepOfFile } from '../../src/providers/session-ledger-core.js';

export interface LocalLedgerConnection {
  hasCapability(c: string): boolean;
  send(cmd: string, p: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** Every command sent, newest last. */
  sent: Array<Record<string, unknown>>;
}

export function localLedgerConnection(): LocalLedgerConnection {
  const conn: LocalLedgerConnection = {
    sent: [],
    hasCapability: (c) => c === 'ledger-v1',
    async send(cmd, p) {
      conn.sent.push({ cmd, ...p });
      if (cmd !== 'ledger.scan') return { ok: false, error: `unknown command: ${cmd}` };
      // Read per call: the mocked constants give each test file its own CLAUDE_HOME.
      const { CLAUDE_HOME } = await import('../../src/constants.js');
      const file = await resolveJsonlPathHostLocal(String(p.sid), p.cwd as string | undefined, CLAUDE_HOME as string, { archived: false });
      if (!file) return { ok: true, missing: true };
      const step = await ledgerStepOfFile(file, ledgerCursorArg(p.from), Number(p.stepBytes));
      return step ? { ok: true, ...step } : { ok: false, error: 'ledger.scan: the transcript could not be opened' };
    },
  };
  return conn;
}
