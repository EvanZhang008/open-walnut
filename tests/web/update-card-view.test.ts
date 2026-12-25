/**
 * The words and tones of the Open Walnut card and the Settings build line
 * segment, one per update state. Pinned so the two surfaces keep agreeing and
 * so "not reaching npm" never dresses as a Walnut problem (no amber tone).
 */
import { describe, it, expect } from 'vitest';
import { updateCardView } from '@/components/common/update-card-view';
import { formatUpdateSegment } from '@/components/settings/build-line';
import { updateAvailable } from '@/hooks/useUpdateStatus';
import type { UpdateStatus } from '@/api/update';

const NPM = { kind: 'npm' as const, sourceDir: null, packageRoot: '/usr/local/lib/node_modules/open-walnut', manager: 'npm' as const, updateCommand: 'npm install -g open-walnut@latest' };

function status(over: Partial<UpdateStatus>): UpdateStatus {
  return {
    enabled: true, install: NPM, current: '0.5.1', channel: 'stable', latest: '0.5.1', tags: { latest: '0.5.1', nightly: null }, available: false,
    checkedAt: new Date(Date.now() - 90_000).toISOString(), error: null, checking: false,
    packageUrl: 'https://www.npmjs.com/package/open-walnut', ...over,
  };
}

describe('updateCardView', () => {
  it('a newer release: accent tone, the version, the install command, the restart note, Check now', () => {
    const v = updateCardView(status({ latest: '0.6.0', available: true }));
    expect(v).toMatchObject({ tone: 'update', statusLabel: 'Update', status: '0.6.0 available', statusClass: 'accent', command: 'npm install -g open-walnut@latest', note: 'Restart Walnut after installing', canCheck: true });
  });

  it('with update-on-start on, the note says the next start installs it', () => {
    const v = updateCardView(status({ latest: '0.6.0', available: true, autoUpdate: true }));
    expect(v.note).toBe('Installs itself the next time open-walnut web starts, or run the command now');
    expect(v.command).toBe('npm install -g open-walnut@latest');
  });

  it('a server that installs and restarts itself (live, auto on, nothing held) says so; held or unable keeps the old notes', () => {
    const idle = { ready: false, userIdleMs: null, turnsRunning: 0, waitingSince: null };
    const live = { state: 'idle' as const, version: null, error: null, canInstall: true, held: null, updatesAuto: true, idle };
    expect(updateCardView(status({ latest: '0.6.0', available: true, autoUpdate: true, live })).note)
      .toBe('Installs itself in the background, then restarts once you have been away 10 minutes');
    expect(updateCardView(status({ latest: '0.6.0', available: true, autoUpdate: true, live: { ...live, held: 'failed before' } })).note)
      .toBe('Installs itself the next time open-walnut web starts, or run the command now');
    expect(updateCardView(status({ latest: '0.6.0', available: true, live: { ...live, canInstall: false, updatesAuto: false, state: 'off' as const } })).note)
      .toBe('Restart Walnut after installing');
  });

  it('a Homebrew keg that updates itself keeps its own state, and adds the brew upgrade line in every state', () => {
    const brewHint = { note: 'Homebrew installed this copy, and it updates itself; brew upgrade open-walnut moves it to the compiled file (formula 0.6.0).', command: 'brew upgrade open-walnut' };
    const newer = updateCardView(status({ latest: '0.6.0', available: true, autoUpdate: true, brewHint }));
    expect(newer).toMatchObject({ tone: 'update', command: 'npm install -g open-walnut@latest', note: 'Installs itself the next time open-walnut web starts, or run the command now', brew: brewHint });
    expect(updateCardView(status({ brewHint }))).toMatchObject({ tone: 'ok', status: 'Up to date', brew: brewHint });
    expect(updateCardView(status({ latest: '0.6.0', available: true })).brew).toBeUndefined();
  });

  it('a version installed after the server started (the startup update outlived its wait) asks for a restart', () => {
    const v = updateCardView(status({ latest: '0.6.0', available: true, autoUpdate: true, installed: '0.6.0' }));
    expect(v).toMatchObject({ tone: 'update', status: '0.6.0 installed', note: 'Restart Walnut to use it', canCheck: false });
    expect(v.command).toBeUndefined();
  });

  it('a nightly build names its channel', () => {
    const nightly = status({ current: '0.6.1-nightly.20261001.4', channel: 'nightly', latest: '0.6.1-nightly.20261002.1', tags: { latest: '0.6.0', nightly: '0.6.1-nightly.20261002.1' }, available: true, install: { ...NPM, updateCommand: 'npm install -g open-walnut@nightly' } });
    expect(updateCardView(nightly)).toMatchObject({ status: '0.6.1-nightly.20261002.1 available (nightly)', command: 'npm install -g open-walnut@nightly' });
    const current = updateCardView(status({ current: '0.6.1-nightly.20261002.1', channel: 'nightly', latest: '0.6.1-nightly.20261002.1' }));
    expect(current.status).toBe('Up to date');
    expect(current.note).toMatch(/^Checked 1m ago \(nightly channel\)$/);
  });

  it('a newer release with no manager: the package page instead of a command', () => {
    const v = updateCardView(status({ latest: '0.6.0', available: true, install: { ...NPM, kind: 'other', manager: null, updateCommand: null } }));
    expect(v.command).toBeUndefined();
    expect(v.note).toContain('https://www.npmjs.com/package/open-walnut');
  });

  it('up to date: green, with when it was checked', () => {
    const v = updateCardView(status({}));
    expect(v).toMatchObject({ tone: 'ok', status: 'Up to date', statusClass: 'ok', canCheck: true });
    expect(v.note).toMatch(/^Checked 1m ago$/);
  });

  it('up to date but the last attempt failed: still green, the failure in the note', () => {
    const v = updateCardView(status({ error: 'fetch failed' }));
    expect(v.tone).toBe('ok');
    expect(v.note).toContain('the last check failed (fetch failed)');
  });

  it('never reached the registry: quiet, never amber, the reason as the note', () => {
    const v = updateCardView(status({ latest: null, checkedAt: null, error: 'registry answered HTTP 503' }));
    expect(v).toMatchObject({ tone: 'unreachable', status: 'Registry unreachable', statusClass: '', note: 'registry answered HTTP 503', canCheck: true });
  });

  it('not checked yet', () => {
    expect(updateCardView(status({ latest: null, checkedAt: null }))).toMatchObject({ tone: 'neutral', status: 'Not checked yet', canCheck: true });
  });

  it('a source checkout names the folder and offers no check', () => {
    const v = updateCardView(status({ enabled: false, reason: 'source', latest: null, install: { kind: 'source', sourceDir: '/Users/alice/open-walnut', packageRoot: '/Users/alice/open-walnut', manager: null, updateCommand: null } }));
    expect(v).toMatchObject({ tone: 'neutral', status: 'Source checkout', note: 'Updates with git pull in /Users/alice/open-walnut', canCheck: false });
  });

  it('a source checkout that deploys go live on names no git step', () => {
    const v = updateCardView(status({ enabled: false, reason: 'source', deploysItself: true, latest: null, install: { kind: 'source', sourceDir: '/Users/alice/open-walnut', packageRoot: '/Users/alice/open-walnut', manager: null, updateCommand: null } }));
    expect(v).toMatchObject({ tone: 'neutral', status: 'Updates by itself', canCheck: false });
    expect(v.note).not.toContain('git');
  });

  it('a replica and an opt-out say so without a check', () => {
    expect(updateCardView(status({ enabled: false, reason: 'replica', latest: null }))).toMatchObject({ status: 'Cloud replica', canCheck: false });
    expect(updateCardView(status({ enabled: false, reason: 'opted-out', latest: null }))).toMatchObject({ status: 'Check turned off', note: 'WALNUT_NO_UPDATE_CHECK is set', canCheck: false });
  });
});

describe('formatUpdateSegment and updateAvailable', () => {
  it('only a newer release on an enabled check produces the segment and the dot', () => {
    const newer = status({ latest: '0.6.0', available: true });
    expect(formatUpdateSegment(newer)).toEqual({ text: '0.6.0 available', title: 'Update with: npm install -g open-walnut@latest' });
    expect(updateAvailable(newer)).toBe(true);
    expect(formatUpdateSegment(status({}))).toBeNull();
    expect(updateAvailable(status({}))).toBe(false);
    expect(formatUpdateSegment(null)).toBeNull();
    expect(updateAvailable(null)).toBe(false);
    // A disabled check never claims an update even if a stale `available` rides along.
    expect(formatUpdateSegment(status({ enabled: false, reason: 'source', available: true, latest: '0.6.0' }))).toBeNull();
    expect(updateAvailable(status({ enabled: false, reason: 'source', available: true, latest: '0.6.0' }))).toBe(false);
  });

  it('without a manager the title points at the package page', () => {
    const seg = formatUpdateSegment(status({ latest: '0.6.0', available: true, install: { ...NPM, kind: 'other', manager: null, updateCommand: null } }));
    expect(seg?.title).toBe('A newer Open Walnut is published: https://www.npmjs.com/package/open-walnut');
  });
});
