/**
 * buildHostStatus / listStatusHosts — the ONE shape every host-status surface
 * renders. Pure, so every phase is pinned here rather than being re-derived
 * (differently) by the HTTP route, the WS push and the folder picker.
 */
import { describe, it, expect, vi } from 'vitest';
// The words a Mac server writes ("this Mac"), on any machine the test runs on (src/core/own-machine.ts).
vi.hoisted(() => { process.env.WALNUT_LEADER_PLATFORM = 'darwin'; });
import { buildHostStatus, daemonUpdateSentence, listStatusHosts, type HostDef } from '../../../src/core/hosts/host-status.js';
import { DAEMON_CONNECT_STEPS, describeConnectPhase } from '../../../src/core/sessions/host-connect-hint.js';
import type { DaemonConnectPhase, DaemonConnectState } from '../../../src/providers/daemon-connection.js';
import type { Config } from '../../../src/core/types.js';
import { OWN_ROW_ON, asMachine } from '../../helpers/own-row-machine.js';

const AT = new Date('2026-09-14T09:00:00Z').getTime();

const devbox: HostDef = { hostname: 'devbox.example.test', user: 'builder', label: 'Big dev box' };

function state(phase: DaemonConnectPhase, extra: Partial<DaemonConnectState> = {}): DaemonConnectState {
  return {
    host: 'devbox',
    connected: phase === 'connected',
    phase,
    phaseElapsedMs: 1_200,
    connectElapsedMs: 42_000,
    ...extra,
  };
}

describe('buildHostStatus: the upload step\'s progress bar', () => {
  const upload = (s: ReturnType<typeof buildHostStatus>) => s.steps.find((x) => x.phase === 'upload')!;

  it('puts the bytes so far on the active upload step, and only there', () => {
    const s = buildHostStatus('devbox', devbox, state('upload', { transfer: { via: 'upload', done: 3_000_000, total: 69_948_502 } }), undefined, AT);
    expect(upload(s)).toEqual({ phase: 'upload', label: 'Upload Walnut', status: 'active', progress: { via: 'upload', done: 3_000_000, total: 69_948_502 } });
    expect(s.steps.filter((x) => x.progress)).toHaveLength(1);
    // An upload from here keeps the step's usual sentence.
    expect(s.phaseLabel).toBe(describeConnectPhase('upload', 'Big dev box'));
  });

  it('says the host downloads it when it does', () => {
    const s = buildHostStatus('devbox', devbox, state('upload', { transfer: { via: 'download', done: 0, total: 67_101_187 } }), undefined, AT);
    expect(upload(s).progress).toEqual({ via: 'download', done: 0, total: 67_101_187 });
    expect(s.phaseLabel).toBe('Big dev box is downloading Walnut from its release');
    // Downloaded: the install runs (the check, one run, the rename) and the sentence says so.
    const full = buildHostStatus('devbox', devbox, state('upload', { transfer: { via: 'download', done: 67_101_187, total: 67_101_187 } }), undefined, AT);
    expect(full.phaseLabel).toBe('Big dev box downloaded Walnut from its release and is installing it');
  });

  it('a count past its total reads full, never more', () => {
    const s = buildHostStatus('devbox', devbox, state('upload', { transfer: { via: 'upload', done: 900, total: 500 } }), undefined, AT);
    expect(upload(s).progress).toEqual({ via: 'upload', done: 500, total: 500 });
  });

  it('nothing outside the upload step, without a total, or with no transfer: the steps as before', () => {
    const plain = (phase: DaemonConnectPhase) => buildHostStatus('devbox', devbox, state(phase), undefined, AT);
    for (const phase of ['start', 'connected', 'failed'] as DaemonConnectPhase[]) {
      const s = buildHostStatus('devbox', devbox, state(phase, { transfer: { via: 'upload', done: 1, total: 2 } }), undefined, AT);
      expect(s.steps).toEqual(plain(phase).steps);
      expect(s.phaseLabel).toBe(plain(phase).phaseLabel);
    }
    const noTotal = buildHostStatus('devbox', devbox, state('upload', { transfer: { via: 'download', done: 5, total: 0 } }), undefined, AT);
    expect(noTotal.steps).toEqual(plain('upload').steps);
    expect(noTotal.phaseLabel).toBe(plain('upload').phaseLabel);
    expect(plain('upload').steps.some((x) => 'progress' in x)).toBe(false);
  });
});

describe('buildHostStatus: a host\'s first connect', () => {
  it('carries firstConnect on every step of the connect while it runs', () => {
    for (const phase of ['ssh', 'probe', 'upload', 'start', 'tunnel', 'handshake'] as DaemonConnectPhase[]) {
      expect(buildHostStatus('devbox', devbox, state(phase, { firstConnect: true }), undefined, AT).firstConnect, phase).toBe(true);
    }
  });

  it('never once it ended (connected or failed), and never for a connection that does not say so', () => {
    expect(buildHostStatus('devbox', devbox, state('connected', { firstConnect: true }), undefined, AT).firstConnect).toBeUndefined();
    expect(buildHostStatus('devbox', devbox, state('failed', { firstConnect: true, error: 'Connection refused' }), undefined, AT).firstConnect).toBeUndefined();
    expect(buildHostStatus('devbox', devbox, state('upload'), undefined, AT).firstConnect).toBeUndefined();
  });
});

describe('buildHostStatus — steps and wording per phase', () => {
  it('marks everything before the active step done and everything after todo', () => {
    for (const [i, phase] of DAEMON_CONNECT_STEPS.entries()) {
      const s = buildHostStatus('devbox', devbox, state(phase), undefined, AT);
      expect(s.steps.map((x) => x.status)).toEqual(
        DAEMON_CONNECT_STEPS.map((_, j) => (j < i ? 'done' : j === i ? 'active' : 'todo')),
      );
      expect(s.steps.map((x) => x.phase)).toEqual([...DAEMON_CONNECT_STEPS]);
      expect(s.phaseLabel).toBe(describeConnectPhase(phase, 'Big dev box'));
      expect(s.phase).toBe(phase);
    }
  });

  it('marks every step done once connected, and nothing active for idle/failed/reconnecting', () => {
    const connected = buildHostStatus('devbox', devbox, state('connected'), undefined, AT);
    expect(connected.connected).toBe(true);
    expect(connected.steps.every((x) => x.status === 'done')).toBe(true);

    // Not a position in the sequence: guessing one is how a progress bar lies.
    for (const phase of ['idle', 'failed', 'reconnecting'] as DaemonConnectPhase[]) {
      const s = buildHostStatus('devbox', devbox, state(phase), undefined, AT);
      expect(s.steps.every((x) => x.status === 'todo')).toBe(true);
    }
  });

  it('adds the first-connect note ONLY on the slow upload step', () => {
    for (const phase of DAEMON_CONNECT_STEPS) {
      const s = buildHostStatus('devbox', devbox, state(phase), undefined, AT);
      if (phase === 'upload') {
        expect(s.note).toContain('Big dev box');
        expect(s.note).toContain('minute');
      } else {
        expect(s.note).toBeUndefined();
      }
    }
    expect(buildHostStatus('devbox', devbox, state('connected'), undefined, AT).note).toBeUndefined();
  });

  it('carries the elapsed clocks and the snapshot time through', () => {
    const s = buildHostStatus('devbox', devbox, state('upload'), undefined, AT);
    expect(s).toMatchObject({
      host: 'devbox', label: 'Big dev box', hostname: 'devbox.example.test', user: 'builder',
      phaseElapsedMs: 1_200, connectElapsedMs: 42_000, at: AT,
    });
  });
});

describe('buildHostStatus — a dial of the reconnect loop keeps its last failure', () => {
  // 2026-11-04: an offline PC read only "Reaching home-pc through the host network".
  it('a host network machine dialling again says why the last dial failed, with the host network hint', () => {
    const pc: HostDef = { hostname: 'home-pc.walnut-net.invalid', label: 'home-pc', transport: 'net', endpoint: 'b'.repeat(64) } as HostDef;
    const s = buildHostStatus('home-pc', pc, state('tunnel', { lastError: 'home-pc is not online on the host network: this machine could not reach it', lastKind: 'unreachable', reconnectSince: AT - 60_000 }), undefined, AT);
    expect(s).toMatchObject({ connected: false, phase: 'tunnel', lastError: expect.stringContaining('not online'), lastKind: 'unreachable', reconnectSince: AT - 60_000 });
    expect(s.lastHint).toContain('walnut net status');
    expect(s.lastHint).not.toContain('Public relays');
    // With no relay in use, the hint says why it may not connect and where to turn one on.
    const alone = buildHostStatus('home-pc', pc, state('failed', { error: 'home-pc is not online on the host network: this machine could not reach it, and no relay is in use' }), undefined, AT);
    expect(alone.hint).toContain('walnut net status');
    expect(alone.hint).toContain('behind different routers');
    expect(alone.hint).toContain('pick Public relays in Settings > Remote Hosts > More settings');
    // A first connect's step with no failure behind it carries none.
    expect(buildHostStatus('home-pc', pc, state('tunnel'), undefined, AT).lastError).toBeUndefined();
  });
});

describe('buildHostStatus — a failed connect becomes a next step', () => {
  it('classifies an auth failure and quotes the ssh target the user would type', () => {
    const s = buildHostStatus('devbox', devbox, state('failed', {
      error: 'Permission denied (publickey)', retryInMs: 47_000,
    }), undefined, AT);
    expect(s.error).toBe('Permission denied (publickey)');
    expect(s.kind).toBe('auth');
    expect(s.hint).toContain('ssh builder@devbox.example.test');
    expect(s.retryInMs).toBe(47_000);
  });

  it('does not classify anything when the phase is failed but no error is cached', () => {
    const s = buildHostStatus('devbox', devbox, state('failed'), undefined, AT);
    expect(s.error).toBeUndefined();
    expect(s.kind).toBeUndefined();
    expect(s.hint).toBeUndefined();
  });

  it('never reads the host or user name itself as the cause', () => {
    // A host literally named after a runtime must not be reported as a runtime
    // problem (the classifier blanks the user's own names first).
    const nodeBox: HostDef = { hostname: 'node-box.example.test', user: 'node', label: 'node-box' };
    const s = buildHostStatus('node-box', nodeBox, state('failed', {
      error: 'ssh: connect to host node-box.example.test port 22: Connection refused',
    }), undefined, AT);
    expect(s.kind).toBe('refused');
  });
});

describe('buildHostStatus — queued behind another host', () => {
  it('turns "idle + queued" into a wait with a sentence, no active step and no clock', () => {
    const s = buildHostStatus('marina', { hostname: 'marina.example.test' }, state('idle'), 'queued', AT);
    expect(s.phase).toBe('queued');
    expect(s.phaseLabel).toBe('Waiting for another host to finish connecting, then marina');
    expect(s.steps.every((step) => step.status === 'todo')).toBe(true);   // nothing has started
    expect(s.phaseElapsedMs).toBe(0);
    expect(s.warmup).toBe('queued');
  });

  it('a retried failure (cleared cause, back in line) reads as queued, not as a bare failure', () => {
    // The human hit Retry: the failure cache is gone, the warmup has the host,
    // but a stale 'failed' phase with no error can still be what the pool reports.
    const s = buildHostStatus('marina', { hostname: 'marina.example.test' }, state('failed'), 'queued', AT);
    expect(s.phase).toBe('queued');
    expect(s.error).toBeUndefined();
  });

  it('never hides real progress or a real failure behind "queued"', () => {
    expect(buildHostStatus('m', { hostname: 'm.example.test' }, state('ssh'), 'queued', AT).phase).toBe('ssh');
    expect(buildHostStatus('m', { hostname: 'm.example.test' }, state('connected', { connected: true }), 'queued', AT).phase).toBe('connected');
    const failed = buildHostStatus('m', { hostname: 'm.example.test' },
      state('failed', { error: 'Permission denied (publickey)' }), 'queued', AT);
    expect(failed.phase).toBe('failed');
    expect(failed.error).toBe('Permission denied (publickey)');
    // Running / done / skipped never rewrite the phase either.
    expect(buildHostStatus('m', { hostname: 'm.example.test' }, state('idle'), 'running', AT).phase).toBe('idle');
    expect(buildHostStatus('m', { hostname: 'm.example.test' }, state('idle'), 'skipped', AT).phase).toBe('idle');
  });
});

describe('buildHostStatus — label, warmup and discovered', () => {
  it('falls back to the alias when the host has no label', () => {
    const s = buildHostStatus('marina', { hostname: 'marina.example.test' }, state('ssh'), undefined, AT);
    expect(s.label).toBe('marina');
    expect(s.phaseLabel).toContain('marina');
    expect(s.user).toBeUndefined();
  });

  it('passes the warmup state through, and flags a discovered host', () => {
    const s = buildHostStatus('marina', { hostname: 'marina.example.test', discovered: true },
      state('idle'), 'skipped', AT);
    expect(s.warmup).toBe('skipped');
    expect(s.discovered).toBe(true);

    const plain = buildHostStatus('marina', { hostname: 'marina.example.test' }, state('idle'), undefined, AT);
    expect(plain.warmup).toBeUndefined();
    expect(plain.discovered).toBeUndefined();
  });
});

describe('listStatusHosts', () => {
  const config = {
    hosts: {
      devbox: { hostname: 'devbox.example.test' },
      off: { hostname: 'off.example.test', enabled: false },
      'from-ssh-config': { hostname: 'acme-1.example.test', discovered: true, enabled: true },
      __local__: { hostname: 'localhost' },
    },
  } as unknown as Config;

  it('matches the folder picker: enabled hosts only, discovered included, never __local__', () => {
    expect(listStatusHosts(config).map((h) => h.key)).toEqual(['devbox', 'from-ssh-config']);
  });

  it('answers empty for a config with no hosts at all', () => {
    expect(listStatusHosts({} as Config)).toEqual([]);
  });

  it('leaves out the leading machine\'s own row (never unreachable: it is this machine), and only with the experiment on', async () => {
    const hosts = { devbox: { hostname: 'devbox.example.test' }, 'cloud-box': { hostname: 'cloud-box.example.test' } };
    const keys = (extra: Record<string, unknown>) => listStatusHosts({ hosts, ...extra } as unknown as Config).map((h) => h.key);
    await asMachine('machine-b', () => {
      expect(keys(OWN_ROW_ON)).toEqual(['devbox']);
      expect(keys({ ...OWN_ROW_ON, experimental: { switchable_leader: false } })).toEqual(['devbox', 'cloud-box']);
    });
    await asMachine('machine-a', () => { expect(keys(OWN_ROW_ON)).toEqual(['devbox', 'cloud-box']); });
  });
});

describe('buildHostStatus: first-connect facts (runtime, daemon dir, credential kinds)', () => {
  const readiness = { checkedAt: AT, problems: [], fixes: [] } as unknown as import('../../../src/core/hosts/host-readiness.js').HostReadiness;
  // The daemon's files belong in the home dir; a host whose home cannot hold them keeps them in /tmp, and says so.
  const homeDir = { path: '/home/builder/.cache/open-walnut', fallback: true, freeMb: 4_000, home: '/home/builder' };
  const fallbackDir = { path: '/tmp/open-walnut', fallback: false, reason: '~/.cache/open-walnut is read-only', freeMb: 4_000, home: '/home/builder' };
  const cleanup = "The system's temp cleanup removes files there that nobody touched for days.";

  it('says which runtime the daemon ended up on and where its files live', () => {
    const s = buildHostStatus('devbox', devbox, state('connected', { runtime: 'binary', daemonDir: homeDir }), undefined, AT, readiness);
    expect(s.runtime).toBe('binary');
    expect(s.daemonDir).toEqual({ path: '/home/builder/.cache/open-walnut', display: '~/.cache/open-walnut', fallback: true, freeMb: 4_000 });
    // The home dir is the daemon's place: nothing to warn about, even for a state an older server recorded with a reason.
    expect(s.warnings).toBeUndefined();
    expect(s.readiness).toBe(readiness);
    const old = buildHostStatus('devbox', devbox, state('connected', { daemonDir: { ...homeDir, reason: '/tmp is read-only' } }), undefined, AT, readiness);
    expect(old.warnings).toBeUndefined();
  });

  it('a home dir that cannot hold the daemon leaves it in /tmp, with a warning that names the temp cleanup', () => {
    const s = buildHostStatus('devbox', devbox, state('connected', { runtime: 'binary', daemonDir: fallbackDir }), undefined, AT, readiness);
    expect(s.daemonDir).toEqual({ path: '/tmp/open-walnut', display: '/tmp/open-walnut', fallback: false, reason: '~/.cache/open-walnut is read-only', freeMb: 4_000 });
    expect(s.warnings).toEqual([`Using \`/tmp/open-walnut\` for the Walnut server because \`~/.cache/open-walnut\` is read-only. ${cleanup}`]);
    expect(s.readiness?.problems).toEqual([{
      kind: 'daemon_dir_fallback',
      message: `Big dev box: Using \`/tmp/open-walnut\` for the Walnut server because \`~/.cache/open-walnut\` is read-only. ${cleanup}`,
      commands: [],
    }]);
  });

  it('a disk below 200 MB is a readiness problem with the number and the command that shows where it went', () => {
    const tmpDir = { path: '/tmp/open-walnut', fallback: false, freeMb: 120, home: '/home/builder' };
    const s = buildHostStatus('devbox', devbox, state('connected', { runtime: 'bun', daemonDir: tmpDir }), undefined, AT, readiness);
    expect(s.warnings).toBeUndefined();
    expect(s.readiness?.problems).toEqual([{
      kind: 'disk_low',
      message: 'Big dev box has only 120 MB free where the Walnut server keeps its files (`/tmp/open-walnut`); sessions need at least 200 MB. Free some space there (`df -h /tmp` shows where it went).',
      commands: ['df -h /tmp'],
    }]);
  });

  it('a healthy /tmp adds nothing, and while disconnected the connect error stays the story', () => {
    const ok = { path: '/tmp/open-walnut', fallback: false, freeMb: 9_000, home: '/home/builder' };
    const up = buildHostStatus('devbox', devbox, state('connected', { daemonDir: ok }), undefined, AT, readiness);
    expect(up.readiness).toBe(readiness);
    expect(up.warnings).toBeUndefined();
    const down = buildHostStatus('devbox', devbox, state('failed', { daemonDir: fallbackDir, error: 'x' }), undefined, AT, readiness);
    expect(down.readiness).toBeUndefined();
  });

  it.each([
    ['Permission denied (publickey).\nwalnut-ssh-evidence: cert-expired (SSH certificate expired at 2026-09-14 08:00)', 'cert_expired', false],
    ['Could not open a connection to your authentication agent.', 'agent_missing', false],
    ['@@@@@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\nHost key verification failed.', 'host_key', false],
    ['kex_exchange_identification: Connection closed by remote host\nConnection closed by UNKNOWN port 65535', 'proxy', true],
    // The cached one-line summary of a proxy whose own login expired (the tag keeps the kind).
    ['Error: Acme SSH Client returned an error when reaching to Acme SSH Proxy: An error… [walnut-ssh-evidence: proxy-login (the SSH proxy says its own login is invalid or expired)]', 'proxy_login', false],
  ] as const)('classifies %j as %s (retryable %s)', (error, kind, retryable) => {
    const s = buildHostStatus('devbox', devbox, state('failed', { error }), undefined, AT);
    expect(s.kind).toBe(kind);
    expect(s.retryable).toBe(retryable);
    expect(s.hint).not.toMatch(/[\u2013\u2014]/);
  });

  it('a host key hint names the exact ssh-keygen -R line, with the port when there is one', () => {
    const s = buildHostStatus('devbox', { ...devbox, port: 2222 }, state('failed', { error: 'Host key verification failed.' }), undefined, AT);
    expect(s.hint).toContain("`ssh-keygen -R '[devbox.example.test]:2222'`");
  });
});

describe('buildHostStatus: the wire contract the banner, picker and Settings read', () => {
  it('an ephemeral server says off: grey, no error, no hint, no readiness', () => {
    const s = buildHostStatus('devbox', devbox, state('failed', { error: 'ephemeral server: remote host is off' }), undefined, AT, undefined, { off: true });
    expect(s).toMatchObject({ phase: 'off', phaseLabel: 'Off on this test server', connected: false, serverNow: AT, at: AT });
    expect(s.error).toBeUndefined();
    expect(s.kind).toBeUndefined();
    expect(s.hint).toBeUndefined();
    expect(s.readiness).toBeUndefined();
  });

  it('a failed frame carries retryable, and retryAt only when a re-dial is really scheduled', () => {
    const cert = buildHostStatus('devbox', devbox, state('failed', { error: 'Permission denied (publickey).\nwalnut-ssh-evidence: cert-expired (x)' }),
      undefined, AT, undefined, { credentialRetryAt: AT + 192_000 });
    expect(cert).toMatchObject({ kind: 'cert_expired', retryable: false, retryAt: AT + 192_000 });
    const net = buildHostStatus('devbox', devbox, state('failed', { error: 'ssh: connect to host devbox.example.test port 22: No route to host' }),
      undefined, AT, undefined, { credentialRetryAt: AT + 1 });
    expect(net).toMatchObject({ kind: 'unreachable', retryable: true });
    expect(net.retryAt).toBeUndefined();
  });

  it('a standing reconnect cause keeps its own kind and slow-probe retryAt', () => {
    const s = buildHostStatus('devbox', devbox, state('failed', { error: 'Permission denied (publickey).', kind: 'auth', retryAt: AT + 600_000, reconnectSince: AT - 5_000 }), undefined, AT);
    expect(s).toMatchObject({ kind: 'auth', retryAt: AT + 600_000, reconnectSince: AT - 5_000, retryable: false });
    expect(s.hint).toContain('ssh builder@devbox.example.test');
  });

  it('reconnecting carries lastError / lastKind / lastHint and reconnectSince, never an error', () => {
    const s = buildHostStatus('devbox', devbox, state('reconnecting', { lastError: 'Operation timed out', lastKind: 'timeout', reconnectSince: AT - 60_000, attemptStartedAt: AT - 1_000 }), undefined, AT);
    expect(s).toMatchObject({ phase: 'reconnecting', lastKind: 'timeout', lastError: 'Operation timed out', reconnectSince: AT - 60_000, attemptStartedAt: AT - 1_000 });
    expect(s.lastHint).toBeTruthy();
    expect(s.error).toBeUndefined();
  });

  it('connected frames carry connectedAt; the host_key hint names the port (C37 connect half)', () => {
    const c = buildHostStatus('devbox', devbox, state('connected', { connectedAt: AT - 3_000 }), undefined, AT);
    expect(c.connectedAt).toBe(AT - 3_000);
    const k = buildHostStatus('devbox', { ...devbox, port: 2222 }, state('failed', { error: 'Host key verification failed.' }), undefined, AT);
    expect(k.kind).toBe('host_key');
    expect(k.hint).toContain("'[devbox.example.test]:2222'");
  });
});

// 2026-11-04: a host network Mac went away during its own daemon update, and its status read
// as a plain drop; the update's state now says what happened (daemon-net-update-record.ts).
describe('buildHostStatus: a host away during its own daemon update', () => {
  const at = new Date(2026, 10, 4, 4, 7).getTime();

  it('reads as updating while the link is down, with no failure', () => {
    const s = buildHostStatus('devbox', devbox, state('reconnecting', { daemonUpdate: { state: 'updating', at } }), undefined, AT);
    expect(s.phaseLabel).toBe('Updating the Walnut server on Big dev box (since 4:07 AM); it reconnects once the new one is up');
    expect(s.lastKind).toBeUndefined();
    expect(s.error).toBeUndefined();
  });

  // 2026-11-04 review: away after its update was read as "needs a restart or a new login", untrue
  // for a Mac that is only asleep; only a record that says no daemon runs there says that.
  it('once it has not come back, says it may be asleep, without calling it a daemon failure', () => {
    const sentence = 'The Walnut update on Big dev box at 4:07 AM has not come back yet; Big dev box may be asleep, and it reconnects when it wakes';
    const r = buildHostStatus('devbox', devbox, state('reconnecting', { daemonUpdate: { state: 'lost', at } }), undefined, AT);
    expect(r).toMatchObject({ phaseLabel: sentence, lastHint: sentence, lastError: sentence });
    expect(r.lastKind).not.toBe('daemon');
    expect(r.phaseLabel).not.toContain('restart');
    const f = buildHostStatus('devbox', devbox, state('failed', { error: 'connect ECONNREFUSED', daemonUpdate: { state: 'lost', at } }), undefined, AT);
    expect(f).toMatchObject({ phaseLabel: sentence, hint: sentence, error: 'connect ECONNREFUSED' });
    expect(f.kind).not.toBe('daemon');
  });

  it('an update whose record says no daemon runs there needs a restart or a new login, as the hint of a daemon failure', () => {
    const update = { state: 'down' as const, at, message: 'no daemon answered within 90 s, nor after the previous service config was put back' };
    const sentence = 'The Walnut update on Big dev box at 4:07 AM left no Walnut server running there (no daemon answered within 90 s, nor after the previous service config was put back); Big dev box needs a restart or a new login to start Walnut again';
    expect(daemonUpdateSentence('Big dev box', update)).toBe(sentence);
    const r = buildHostStatus('devbox', devbox, state('reconnecting', { daemonUpdate: update }), undefined, AT);
    expect(r).toMatchObject({ phaseLabel: sentence, lastKind: 'daemon', lastHint: sentence, lastError: sentence });
    const f = buildHostStatus('devbox', devbox, state('failed', { error: 'connect ECONNREFUSED', daemonUpdate: update }), undefined, AT);
    expect(f).toMatchObject({ phaseLabel: sentence, kind: 'daemon', hint: sentence, error: 'connect ECONNREFUSED' });
  });

  it('back with an update that did not go through: a line with the reason, the host connected as it is', () => {
    const update = { state: 'failed' as const, at, message: 'afterwards on the host: no daemon answered within 90 s, so the previous service config was put back' };
    const s = buildHostStatus('devbox', devbox, state('connected', { daemonUpdate: update }), undefined, AT);
    expect(s.connected).toBe(true);
    expect(s.phaseLabel).toBe(describeConnectPhase('connected', 'Big dev box'));
    expect(s.warnings).toEqual([daemonUpdateSentence('Big dev box', update)]);
    expect(s.warnings![0]).toContain('did not go through, so the Walnut server it had keeps serving: afterwards on the host: no daemon answered within 90 s');
  });

  it('a failure while the host is away again is not repeated as a line, and no update adds nothing', () => {
    const away = buildHostStatus('devbox', devbox, state('reconnecting', { daemonUpdate: { state: 'failed', at, message: 'x' } }), undefined, AT);
    expect(away.warnings).toBeUndefined();
    expect(away.phaseLabel).toBe(describeConnectPhase('reconnecting', 'Big dev box'));
    const plain = buildHostStatus('devbox', devbox, state('connected'), undefined, AT);
    expect(plain.warnings).toBeUndefined();
  });
});

describe('buildHostStatus: which route the host has, so a surface knows what only SSH can do', () => {
  const net: HostDef = { hostname: 'studio.walnut-net.invalid', transport: 'net', label: 'Studio' };
  const cloud: HostDef = { hostname: 'cloud', cloud_box: true };

  it('an SSH host carries no route fields (older clients and SSH hosts read the same frame)', () => {
    const s = buildHostStatus('devbox', devbox, state('connected'), undefined, AT);
    expect(s).not.toHaveProperty('ssh');
    expect(s).not.toHaveProperty('via');
  });

  it('a host-network machine and the cloud box say they have no SSH route, and which one they have', () => {
    expect(buildHostStatus('studio', net, state('connected'), undefined, AT)).toMatchObject({ ssh: false, via: 'host-network' });
    expect(buildHostStatus('__cloudbox__', cloud, state('idle'), undefined, AT)).toMatchObject({ ssh: false, via: 'cloud' });
  });

  it('says so in every phase, the ephemeral "off" frame included', () => {
    for (const phase of ['idle', 'tunnel', 'failed', 'reconnecting'] as const) {
      expect(buildHostStatus('studio', net, state(phase), undefined, AT), phase).toMatchObject({ ssh: false, via: 'host-network' });
    }
    expect(buildHostStatus('studio', net, state('idle'), undefined, AT, undefined, { off: true })).toMatchObject({ ssh: false, via: 'host-network' });
  });
});

describe('buildHostStatus: the name the machine calls itself', () => {
  it('carries the daemon\'s own host name when the link said one, and nothing otherwise', () => {
    const named = buildHostStatus('devbox', devbox, state('connected', { machineName: 'devbox-7.lan.example.test' }), undefined, AT);
    expect(named.machineName).toBe('devbox-7.lan.example.test');
    expect('machineName' in buildHostStatus('devbox', devbox, state('connected'), undefined, AT)).toBe(false);
  });
});

describe('buildHostStatus: how the host\'s daemon gets a newer build, in the one wording', () => {
  it('says it per connection kind, as DaemonConnection\'s refusals do', async () => {
    const { daemonUpdateHowSentence, DAEMON_LINK_KINDS } = await import('../../../src/providers/daemon-update-paths.js');
    const { hostDaemonLinkKind } = await import('../../../src/core/hosts/host-status.js');
    const net: HostDef = { hostname: 'studio.walnut-net.invalid', label: 'Studio', transport: 'net' };
    const cloud: HostDef = { hostname: 'box.example.test', label: 'Cloud', cloud_box: true };
    const how = (key: string, def: HostDef) => buildHostStatus(key, def, state('connected'), undefined, AT).daemonUpdateHow;
    expect(how('devbox', devbox)).toBe('Walnut updates its server on Big dev box by itself over SSH (at most once every 2 hours; a feature that needs the newer one starts it sooner), or host_daemon_update devbox does it now');
    expect(how('studio', net)).toMatch(/^Walnut updates its server on Studio by itself after a deploy .*"Update Walnut there" in Settings › Hosts/);
    expect(how('__cloudbox__', cloud)).toMatch(/^Deploying the cloud companion updates Walnut there/);
    expect(how('studio', net)).toBe(daemonUpdateHowSentence(hostDaemonLinkKind('studio', net), 'Studio'));
    // Its automatic update turned off on this Mac: the request is the way, and the sentence says so.
    expect(daemonUpdateHowSentence('net', 'Studio', { env: { WALNUT_NET_DAEMON_UPDATE: '0' } })).toMatch(/turned off on this Mac \(WALNUT_NET_DAEMON_UPDATE=0\): use "Update Walnut there"/);
    // Never the old claim that it updates when this Mac reconnects.
    for (const kind of DAEMON_LINK_KINDS) expect(daemonUpdateHowSentence(kind, 'X')).not.toMatch(/reconnects to it/);
  });
});
