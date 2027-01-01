/**
 * The Transfer dialog's launch defaults (web/src/components/transfer/transfer-model.ts):
 * the new session starts on the source's model, effort and permissions on the same
 * engine, on the engine's own default elsewhere, and the request names only
 * what the person changed.
 */
import { describe, it, expect } from 'vitest';
import type { TransferOptions, TransferSource } from '../../web/src/api/transfer';
import { buildTransferBody, effectiveMode, formWithPicks, hostLock, initialForm, picksOf, restLine, startsNewSession, submitBlocker, withEngine } from '../../web/src/components/transfer/transfer-model';

const source: TransferSource = {
  sessionId: 's-1', engine: 'claude', host: '__local__', cwd: '/work/repo',
  model: 'opus[1m]', effort: 'high', permissionMode: 'plan',
};
const options: TransferOptions = {
  taskId: 't-1', source,
  engines: [{ id: 'claude', displayName: 'Claude Code' }, { id: 'codex', displayName: 'Codex' }],
  hosts: [{ alias: '__local__', kind: 'laptop', probedAt: null }, { alias: 'devbox', kind: 'dev-box', probedAt: null }],
  options: [
    { engine: 'claude', host: '__local__' }, { engine: 'claude', host: 'devbox' },
    { engine: 'codex', host: '__local__' }, { engine: 'codex', host: 'devbox', blockedReason: 'codex is not installed on devbox' },
  ],
};

describe('what ends the turn that runs', () => {
  it('is a new session: another engine, host or folder, or a start from a summary; not a change of model, effort or mode', () => {
    const form = initialForm(source);
    for (const patch of [{ engine: 'codex' }, { host: 'devbox' }, { dir: 'custom' as const, customPath: '/work/other' }, { mode: 'brief' as const }]) {
      expect(startsNewSession(options, { ...form, ...patch })).toBe(true);
    }
    for (const patch of [{}, { model: 'sonnet' }, { permissionMode: 'accept' }, { dir: 'custom' as const, customPath: '/work/repo/' }]) {
      expect(startsNewSession(options, { ...form, ...patch })).toBe(false);
    }
  });
});

describe('transfer launch defaults', () => {
  it('starts on the source session\'s model, effort and permissions, and an untouched dialog sends none of them', () => {
    const form = initialForm(source);
    expect(form).toMatchObject({ model: 'opus[1m]', effort: 'high', permissionMode: 'plan' });
    const body = buildTransferBody(source, { ...form, host: 'devbox' });
    expect(body).not.toHaveProperty('model');
    expect(body).not.toHaveProperty('effort');
    expect(body).not.toHaveProperty('permission_mode');
  });

  it('sends what the person picked', () => {
    const form = { ...initialForm(source), host: 'devbox', model: 'sonnet', effort: 'low' as const, permissionMode: 'accept' as const };
    expect(buildTransferBody(source, form)).toMatchObject({ model: 'sonnet', effort: 'low', permission_mode: 'accept' });
  });

  it('Auto on the same harness asks for the harness default, not the source model', () => {
    const form = { ...initialForm(source), host: 'devbox', model: undefined };
    expect(buildTransferBody(source, form).model).toBe('default');
  });

  it('another harness drops the model and effort and keeps the permissions', () => {
    const form = { ...initialForm(source), ...withEngine(initialForm(source), source, 'codex') };
    expect(form).toMatchObject({ engine: 'codex', model: undefined, effort: undefined, permissionMode: 'plan' });
    const body = buildTransferBody(source, form);
    expect(body).not.toHaveProperty('model');
    expect(body).not.toHaveProperty('permission_mode');
    // Back to the source harness brings its model and effort back.
    expect(withEngine(form, source, 'claude')).toMatchObject({ engine: 'claude', model: 'opus[1m]', effort: 'high' });
  });

  it('a source on the CLI\'s own default model starts on Auto, and Auto sends no model', () => {
    const onDefault = { ...source, model: 'default', runningModel: 'global.anthropic.claude-opus-5-5[1m]' };
    const form = initialForm(onDefault);
    expect(form.model).toBeUndefined();
    expect(buildTransferBody(onDefault, { ...form, host: 'devbox' })).not.toHaveProperty('model');
    expect(buildTransferBody(onDefault, { ...form, host: 'devbox', model: 'sonnet' }).model).toBe('sonnet');
  });

  it('a model change alone is enough to transfer; nothing changed is not', () => {
    expect(submitBlocker(options, initialForm(source))).toMatch(/Nothing would change/);
    expect(submitBlocker(options, { ...initialForm(source), model: 'sonnet' })).toBeNull();
  });

  it('an effort, a mode or a brief alone is enough too: the task keeps going with it (2026-12-18)', () => {
    const form = initialForm(source);
    expect(submitBlocker(options, { ...form, effort: form.effort === 'low' ? 'high' : 'low' })).toBeNull();
    expect(submitBlocker(options, { ...form, permissionMode: form.permissionMode === 'plan' ? 'accept' : 'plan' })).toBeNull();
    expect(submitBlocker(options, { ...form, mode: 'brief' })).toBeNull();
  });

  it('how the conversation goes follows the server until the person picks, and an unpicked way is not sent', () => {
    const form = { ...initialForm(source), host: 'devbox' };
    expect(effectiveMode(form, {})).toBe('carry');
    expect(effectiveMode(form, { defaultMode: 'brief' })).toBe('brief');
    expect(effectiveMode({ ...form, mode: 'carry' }, { defaultMode: 'brief' })).toBe('carry');
    expect(buildTransferBody(source, form)).not.toHaveProperty('mode');
    expect(buildTransferBody(source, { ...form, mode: 'carry' })).toMatchObject({ mode: 'carry' });
    // The default alone changes nothing: the dialog still asks for a change.
    expect(submitBlocker({ ...options, defaultMode: 'brief' }, initialForm(source))).toMatch(/Nothing would change/);
  });

  it('"Let Walnut choose" on the same host, or the same folder with a trailing slash, is no change', () => {
    const form = initialForm(source);
    expect(submitBlocker(options, { ...form, dir: 'auto' })).toMatch(/Nothing would change/);
    expect(submitBlocker(options, { ...form, dir: 'custom', customPath: `${source.cwd}/` })).toMatch(/Nothing would change/);
  });

  it('the body never asks to keep a source task: there is only the one task', () => {
    expect(buildTransferBody(source, { ...initialForm(source), host: 'devbox' })).not.toHaveProperty('keep_source');
  });
});

describe('what cannot be picked', () => {
  const away: TransferOptions = {
    ...options,
    hosts: [...options.hosts, { alias: 'attic', label: 'Attic', kind: 'unknown', probedAt: null, connected: false }],
    options: [...options.options, ...['claude', 'codex'].map((engine) => ({ engine, host: 'attic', blockedReason: 'Attic is not connected now' }))],
  };

  it('a host that is not connected is locked whatever engine is picked', () => {
    for (const engine of ['claude', 'codex']) expect(hostLock(away, { ...initialForm(source), engine }, 'attic')).toBe('Attic is not connected now');
  });

  it('a task whose own host is away says to pick another, and the other hosts are open', () => {
    const onAttic = { ...source, host: 'attic' };
    expect(submitBlocker({ ...away, source: onAttic }, initialForm(onAttic))).toBe('Attic is not connected now. Pick another host.');
    expect(hostLock({ ...away, source: onAttic }, { ...initialForm(onAttic), engine: 'codex' }, 'devbox')).toBeNull();
  });

  it('a host without the picked engine is locked; it opens when it is the only way to an engine the picked host lacks', () => {
    expect(hostLock(options, { ...initialForm(source), engine: 'codex' }, 'devbox')).toBe('codex is not installed on devbox');
    // Claude is only here and Codex only there: with both rows locked nothing could be picked at all.
    const split: TransferOptions = { ...options, options: [
      { engine: 'claude', host: '__local__' }, { engine: 'claude', host: 'devbox', blockedReason: 'Claude Code is not installed on devbox' },
      { engine: 'codex', host: '__local__', blockedReason: 'Codex is not installed on this Mac' }, { engine: 'codex', host: 'devbox' },
    ] };
    const form = initialForm(source);
    expect(hostLock(split, form, 'devbox')).toBeNull();
    expect(submitBlocker(split, { ...form, host: 'devbox' })).toBe('Claude Code is not installed on devbox. Pick another engine or host.');
    expect(submitBlocker(split, { ...form, host: 'devbox', engine: 'codex' })).toBeNull();
  });
});

describe('a window that was closed', () => {
  it('gives its picks to the next one for the same session, and nothing when nothing was picked', () => {
    const form = { ...initialForm(source), ...withEngine(initialForm(source), source, 'codex'), mode: 'carry' as const, message: 'Sweep the porch.' };
    const kept = picksOf(source, form)!;
    // The words are drafts of their own.
    expect(kept.patch).not.toHaveProperty('message');
    expect(formWithPicks(options, source, kept)).toMatchObject({ engine: 'codex', mode: 'carry', model: undefined, effort: undefined, message: '' });
    expect(picksOf(source, { ...initialForm(source), message: 'Sweep the porch.' })).toBeNull();
  });

  it('a later session, or a host no longer listed, starts fresh', () => {
    const kept = picksOf(source, { ...initialForm(source), host: 'devbox' })!;
    expect(formWithPicks(options, source, kept).host).toBe('devbox');
    expect(formWithPicks(options, { ...source, sessionId: 's-2' }, kept)).toEqual(initialForm(source));
    expect(formWithPicks({ ...options, hosts: options.hosts.slice(0, 1) }, source, kept)).toEqual(initialForm(source));
  });
});

describe('the line over model, permissions and folder', () => {
  const line = (patch: Partial<ReturnType<typeof initialForm>>) => restLine(options, source, { ...initialForm(source), ...patch }, { model: 'Sonnet', permission: 'Bypass' });
  it('says they are as now until one of them would differ', () => {
    expect(line({})).toBe('as now');
    expect(line({ model: 'sonnet' })).toBe('Sonnet, same permissions, same folder');
    expect(line({ permissionMode: 'bypass' })).toBe('same model, Bypass, same folder');
    expect(line({ host: 'devbox' })).toBe('same model, same permissions, a folder Walnut picks');
    expect(line({ engine: 'codex', model: undefined, effort: undefined })).toBe("Codex's own model, same permissions, same folder");
    expect(line({ dir: 'custom', customPath: '/srv/porch' })).toBe('same model, same permissions, /srv/porch');
  });
});
