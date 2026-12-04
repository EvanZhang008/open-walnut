/**
 * A launch plan for a start addressed to the leading machine's own host row (leader/switch/own-host-row.ts) names no host:
 * it runs on this machine, as a plan for `__local__` does. The plan's host is what the session record gets, and the daemon
 * pool answers by that name (this machine's daemon is pooled as `__local__` only). With the experiment off the row is an
 * ordinary host and the plan keeps it.
 */
import { describe, it, expect, vi } from 'vitest';
import { createMockConstants } from '../../helpers/mock-constants.js';
vi.mock('../../../src/constants.js', () => createMockConstants('launch-plan-own-row'));
import { resolveTaskLaunchReadOnly } from '../../../src/core/sessions/task-launch-plan.js';
import { addTask } from '../../../src/core/task-manager.js';
import { updateConfig } from '../../../src/core/config-manager.js';
import { OWN_ROW_ON, asMachine } from '../../helpers/own-row-machine.js';

const HOSTS = { 'cloud-box': { hostname: 'cloud-box.invalid', enabled: true }, devbox: { hostname: 'dev.invalid', enabled: true } };

describe('a launch plan for the own row', () => {
  it('names no host, and keeps the folder the start gave', async () => {
    await updateConfig({ hosts: HOSTS, ...OWN_ROW_ON } as never);
    const task = (await addTask({ title: 'Own row', project: '' })).task;
    const plan = await asMachine('machine-b', () => resolveTaskLaunchReadOnly(task, { taskIdPrefix: task.id, source: 'fixture', host: 'cloud-box', cwd: '/repo/walnut' }));
    expect(plan.host).toBe('');
    expect(plan.cwd).toBe('/repo/walnut');
  });

  it('any other row, the row on the other machine, and the row with the experiment off keep their host', async () => {
    await updateConfig({ hosts: HOSTS, ...OWN_ROW_ON } as never);
    const task = (await addTask({ title: 'Other rows', project: '' })).task;
    const plan = (host: string, machine: string) => asMachine(machine, () => resolveTaskLaunchReadOnly(task, { taskIdPrefix: task.id, source: 'fixture', host, cwd: '/repo/walnut' }));
    expect((await plan('devbox', 'machine-b')).host).toBe('devbox');
    expect((await plan('cloud-box', 'machine-a')).host).toBe('cloud-box');
    await updateConfig({ experimental: { switchable_leader: false } } as never);
    expect((await plan('cloud-box', 'machine-b')).host).toBe('cloud-box');
  });
});
