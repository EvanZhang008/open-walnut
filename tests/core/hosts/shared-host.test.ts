/**
 * A machine other people use too (config `shared_hosts`, core/hosts/shared-host.ts): marked under one
 * name, it is shared under every name it has; the user's own machines are not.
 */
import { describe, expect, it } from 'vitest';
import { sharedIn } from '../../../src/core/hosts/shared-host.js';
import { marksOf } from '../../../src/core/hosts/shared-marks.js';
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

  it('counts a mark that is not understood as a mark: a copy cannot be taken back', () => {
    const marks = (shared: unknown) => Object.keys(marksOf(shared, hosts) ?? {}).sort();
    for (const on of [true, 'true', 'yes', 'no', 1, 'shared', [], {}]) expect(marks({ 'box-two': on }), JSON.stringify(on)).toEqual(['box-two']);
    for (const named of [['box-two'], 'box-two', [{ 'box-two': true }], 'Box-Two', { 'Box-Two': true }, ['BOX-TWO ']]) expect(marks(named), JSON.stringify(named)).toEqual(['box-two']);
    expect(marks({ 'box-one': true, 'Box-Two': 'yes', gone: true })).toEqual(['box-one', 'box-two', 'gone']);
    // What names no machine at all says only that one is shared: each of them may be it.
    for (const all of [true, 'yes', 1, [7]]) expect(marks(all), JSON.stringify(all)).toEqual([...Object.keys(hosts), CLOUD_BOX_HOST_ALIAS].sort());
    for (const off of [false, null, '', [], {}, { 'box-two': false }, { 'box-two': null }, [null]]) expect(marks(off), JSON.stringify(off)).toEqual([]);
    expect(marksOf(undefined, hosts), 'no such setting').toBeUndefined();
    expect(sharedIn({ hosts, shared_hosts: ['Box-Two'] as never }, 'box-two')).toBe('marked');
    expect(sharedIn({ hosts, shared_hosts: ['Box-Two'] as never }, 'box-one')).toBeNull();
  });

  it('takes what the rows say of two names, also when the marked one never connected', () => {
    const rows = { plot: row('Plot.Example.test '), 'plot-ssh': row('plot.example.test', { port: 22, user: 'gardener' }), shed: row('192.0.2.30'), 'shed-alias': row('shed'), barn: row('192.0.2.40') } as never;
    expect(sharedIn({ hosts: rows, shared_hosts: { plot: true } }, 'plot-ssh'), 'one address, written differently').toBe('marked');
    expect(sharedIn({ hosts: rows, shared_hosts: { 'shed-alias': true } }, 'shed'), 'its address is the other name').toBe('marked');
    expect(sharedIn({ hosts: rows, shared_hosts: { shed: true } }, 'shed-alias')).toBe('marked');
    expect(sharedIn({ hosts: rows, shared_hosts: { 'shed-alias': true } }, 'barn')).toBeNull();
    // A third name, one process with the row that shares the marked one's address.
    expect(sharedIn({ hosts: rows, shared_hosts: { 'shed-alias': true } }, 'barn', (a, b) => [a, b].sort().join() === 'barn,shed')).toBe('marked');
  });

  it('two machines behind one address, by port, are two', () => {
    const rows = { devbox: row('gate.example.test', { port: 2201 }), newdev: row('gate.example.test', { port: 2202 }), 'devbox-ssh': row('devbox', { port: 2201 }), cloudbox: row('devbox', { port: 2203 }), gate: row('devbox') } as never;
    const c = { hosts: rows, shared_hosts: { devbox: true } };
    for (const one of ['devbox', 'devbox-ssh', 'gate']) expect(sharedIn(c, one), one).toBe('marked');
    for (const other of ['newdev', 'cloudbox']) expect(sharedIn(c, other), other).toBeNull();
    // What their links proved counts over what the rows say.
    expect(sharedIn(c, 'newdev', (a, b) => [a, b].sort().join() === 'devbox,newdev')).toBe('marked');
  });

  it('says why a pod and an unknown host count, so a move can tell them from a marked machine', () => {
    expect(sharedIn({ hosts }, 'task-pod')).toBe('pod');
    expect(sharedIn({ hosts }, 'never-heard-of')).toBe('unknown');
    expect(sharedIn({ hosts }, 'toString')).toBe('unknown');
  });
});
