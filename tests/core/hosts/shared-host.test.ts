/**
 * A machine other people use too (config `shared_hosts`, core/hosts/shared-host.ts): marked under one
 * name, it is shared under every name it has; the user's own machines are not.
 */
import { describe, expect, it } from 'vitest';
import { sharedIn } from '../../../src/core/hosts/shared-host.js';
import { CLOUD_BOX_HOST_ALIAS } from '../../../src/core/hosts/cloud-box-host.js';

const row = (hostname: string, more: object = {}) => ({ hostname, ...more });
const hosts = {
  'box-one': row('192.0.2.10'), 'box-one-ssh': row('192.0.2.10'), 'box-two': row('192.0.2.20'), 'box-net': row('net', { transport: 'net' }),
  'task-pod': row('pod', { pod: { backend: 'cluster' } }),
} as never;

describe('sharedIn', () => {
  it('names a machine marked by hand, under any of its names', () => {
    const c = { hosts, shared_hosts: { 'box-one': true } };
    expect(sharedIn(c, 'box-one')).toBe('marked');
    expect(sharedIn(c, 'box-one-ssh')).toBe('marked');
    expect(sharedIn(c, 'box-net')).toBeNull();
    expect(sharedIn(c, 'box-net', (a, b) => [a, b].sort().join() === 'box-net,box-one')).toBe('marked');
    // Marked before its row came, or under a name whose row is gone.
    expect(sharedIn({ hosts, shared_hosts: { gone: true } }, 'gone')).toBe('marked');
  });

  it("leaves the user's own machines out, and one switched off again", () => {
    const c = { hosts, shared_hosts: { 'box-one': false } };
    for (const own of ['box-one', 'box-two', '__local__', 'local', undefined, CLOUD_BOX_HOST_ALIAS]) expect(sharedIn(c, own), String(own)).toBeNull();
    expect(sharedIn({ hosts }, 'box-two')).toBeNull();
    // This machine is the user's own whatever a list says.
    expect(sharedIn({ hosts, shared_hosts: { __local__: true } }, '__local__')).toBeNull();
  });

  it('says why a pod and an unknown host count, so a move can tell them from a marked machine', () => {
    expect(sharedIn({ hosts }, 'task-pod')).toBe('pod');
    expect(sharedIn({ hosts }, 'never-heard-of')).toBe('unknown');
    expect(sharedIn({ hosts }, 'toString')).toBe('unknown');
  });
});
