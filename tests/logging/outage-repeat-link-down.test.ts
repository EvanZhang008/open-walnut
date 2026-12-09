/**
 * A warn about work a host link failed (`linkDown`, written by linkFailureFields) is told once
 * per outage per host and kind of line (src/logging/outage-repeat.ts).
 *
 * 2026-12-09: the Mac's network dropped for about 15 minutes. The daemon pushes are tried again
 * on every change, and "routine spawn template push failed" was warned 36 times across five
 * hosts, raising the log-spike alarm: only its "not connected" tellings named a link by their
 * words, the timeouts and "connection closed before ... answered" did not. The guard runs
 * through the real logger with the health monitor's tap, and a scan finds every push failure
 * warn in src/ that names a host and does not carry the link failure for the fold.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../src/logging/logger.js', () => ({ writeLogEntry: vi.fn() }));

import { createSubsystemLogger, setLogLevelTap } from '../../src/logging/subsystem.js';
import { writeLogEntry } from '../../src/logging/logger.js';
import { OUTAGE_REPEAT_WINDOW_MS, releaseOutageRepeats, resetOutageRepeatsForTests } from '../../src/logging/outage-repeat.js';
import { linkFailureFields, markLinkFailure, LINK_FAILURE_KINDS } from '../../src/providers/link-failure.js';

const written = vi.mocked(writeLogEntry);
const tapped: Array<{ level: string; message: string }> = [];
let stderrSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  resetOutageRepeatsForTests();
  written.mockClear();
  tapped.length = 0;
  setLogLevelTap((level, _subsystem, message) => { tapped.push({ level, message }); });
  stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});
afterEach(() => {
  setLogLevelTap(null);
  stderrSpy.mockRestore();
  vi.useRealTimers();
});

const MESSAGE = 'DaemonConnection: routine spawn template push failed; routine runs on this host wait for this Mac';

/** The incident's three errors, as daemon-connection.ts raises them (host names neutral). */
function incidentErrors(host: string, i: number): Error[] {
  return [
    markLinkFailure(new Error(`daemon command timeout: leader.spawnTemplate (15000ms) [traceId=${i}a${i}b]`), 'no-answer'),
    markLinkFailure(new Error(`daemon command lost: leader.spawnTemplate: connection closed before ${host} answered [traceId=c${i}]`), 'lost'),
    markLinkFailure(new Error(`DaemonConnection not connected to ${host}`), 'no-link'),
  ];
}

describe('a push retried on every change while its host link is down', () => {
  it('is warned once per host over the whole outage, the retries written at info saying why', () => {
    const hosts = ['devbox', 'otherbox', 'podbox', 'laptop'];
    for (let i = 0; i < 10; i++) {
      for (const host of hosts) for (const err of incidentErrors(host, i)) createSubsystemLogger('session').warn(MESSAGE, { host, ...linkFailureFields(err) });
    }
    // 120 tellings before the fix; one per host now.
    expect(tapped.filter((t) => t.level === 'warn')).toHaveLength(hosts.length);
    expect(written).toHaveBeenCalledTimes(120);
    const repeats = written.mock.calls.map((c) => c[0]).filter((e) => e.level === 'info');
    expect(repeats).toHaveLength(116);
    expect(repeats.every((e) => typeof e.outageRepeat === 'string' && e.outageRepeat.startsWith('host:'))).toBe(true);
    // The kind stays in the line, for forensics.
    expect(new Set(repeats.map((e) => e.linkDown))).toEqual(new Set(LINK_FAILURE_KINDS));
  });

  it('is told again after the host recovered or the window passed', () => {
    vi.useFakeTimers();
    const warn = (host: string) => createSubsystemLogger('session').warn(MESSAGE, { host, ...linkFailureFields(incidentErrors(host, 0)[0]) });
    warn('devbox'); warn('devbox');
    expect(tapped).toHaveLength(1);
    releaseOutageRepeats(['host:devbox']);
    warn('devbox');
    expect(tapped).toHaveLength(2);
    vi.advanceTimersByTime(OUTAGE_REPEAT_WINDOW_MS);
    warn('devbox');
    expect(tapped).toHaveLength(3);
  });

  it('keeps its level when it is not a link failure, on the local host, or as an error', () => {
    const refused = new Error('leader.spawnTemplate refused');
    for (let i = 0; i < 3; i++) createSubsystemLogger('session').warn(MESSAGE, { host: 'devbox', ...linkFailureFields(refused) });
    expect(tapped).toHaveLength(3);
    tapped.length = 0;
    const lost = incidentErrors('__local__', 0)[1];
    for (let i = 0; i < 3; i++) createSubsystemLogger('session').warn(MESSAGE, { host: '__local__', ...linkFailureFields(lost) });
    expect(tapped).toHaveLength(3);
    tapped.length = 0;
    // The Mac's own daemon dialled by its URL is local too.
    for (let i = 0; i < 3; i++) createSubsystemLogger('session').warn(MESSAGE, { host: 'direct:ws://127.0.0.1:7777', ...linkFailureFields(lost) });
    expect(tapped).toHaveLength(3);
    tapped.length = 0;
    for (let i = 0; i < 3; i++) createSubsystemLogger('web').error('some push failed', { host: 'devbox', ...linkFailureFields(incidentErrors('devbox', i)[0]) });
    expect(tapped).toHaveLength(3);
  });
});

describe('every push failure warn that names a host carries its link failure for the fold', () => {
  /** Warns that say "push ... failed" about something that is not a host link, each with why. */
  const NOT_A_HOST_LINK = new Map<string, string>([
    ['DaemonConnection: trigger push routing failed', 'reads the local alias config; no command crossed a link'],
    ['trigger push failed', 'the import of the daemon module failed; no command crossed a link'],
    ['plugin push failed', 'one copy a plugin asked for, never retried on change; its error is the copy\'s own sentence'],
  ]);
  const PUSH_FAILED = /\b(?:push\b.*\bfailed|not pushed|(?:could not|cannot|can't) push|leader\.configure failed)\b/i;

  function sourceFiles(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name);
      return e.isDirectory() ? sourceFiles(p) : /\.tsx?$/.test(e.name) ? [p] : [];
    });
  }

  /** The argument text of the call whose `(` is at `open`, to its matching `)` (strings skipped). */
  function callArgs(text: string, open: number): string {
    let depth = 0;
    for (let i = open; i < text.length; i++) {
      const c = text[i];
      if (c === "'" || c === '"' || c === '`') {
        for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++;
      } else if (c === '(') depth++;
      else if (c === ')' && --depth === 0) return text.slice(open + 1, i);
    }
    return text.slice(open + 1);
  }

  it('finds the known members, and each uses linkFailureFields', () => {
    const root = path.resolve(__dirname, '../..');
    const found: string[] = [];
    const missing: string[] = [];
    for (const file of sourceFiles(path.join(root, 'src'))) {
      const text = fs.readFileSync(file, 'utf8');
      const call = /\.warn\(/g;
      for (let m = call.exec(text); m; m = call.exec(text)) {
        const args = callArgs(text, m.index + m[0].length - 1);
        // The message: the string literals before the meta object (`${` inside a template is not its start).
        const head = args.split(/,\s*\{/)[0];
        const messages = [...head.matchAll(/(['"`])((?:(?!\1).)*)\1/g)].map((x) => x[2]).filter((x) => PUSH_FAILED.test(x) && !NOT_A_HOST_LINK.has(x));
        if (messages.length === 0) continue;
        // A warn naming no host has no outage to fold into.
        if (!/[{,]\s*host\s*[:,}]/.test(args)) continue;
        const where = `${path.relative(root, file)}: ${messages.join(' | ')}`;
        found.push(where);
        if (!/\blinkFailureFields\(/.test(args)) missing.push(where);
      }
    }
    expect(missing, 'a push failure warn with a host: log its error with ...linkFailureFields(err)').toEqual([]);
    for (const known of ['routine spawn template push failed', 'host slice push failed', 'triggers push failed', 'daemon hooks push failed', 'bridge config push failed', 'leader.configure failed; the copy goes bound', 'the spawn template was not pushed']) {
      expect(found.some((f) => f.includes(known))).toBe(true);
    }
    for (const message of NOT_A_HOST_LINK.keys()) {
      expect(sourceFiles(path.join(root, 'src')).some((f) => fs.readFileSync(f, 'utf8').includes(message))).toBe(true);
    }
  });
});
