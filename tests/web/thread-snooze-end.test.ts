/**
 * When the Threads view reads again by itself (web/src/components/org/thread-drawn-now.ts nextSnoozeEnd):
 * at the soonest snooze to end, a thread's (open) or a message's of the node (review r1 of stage 2,
 * finding 3: a reply snoozed for 10 minutes reads Wait, and the head stayed Wait/WIP after it ended until
 * an unrelated read), its first post's too, on a closed thread too; ended snoozes are passed over.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest';
import { nextSnoozeEnd } from '../../web/src/components/org/thread-drawn-now';
import type { OrgThread } from '../../web/src/api/org-threads';

const NOW = Date.parse('2026-12-21T12:00:00Z');
const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
const snoozed = (min: number) => ({ snoozed: { until: at(min), at: at(-5), by: 'human' } });
const thread = (id: string, more: Record<string, unknown> = {}): OrgThread =>
  ({ id, title: `Bed ${id}`, state: 'answered', messages: [], createdAt: at(-60), updatedAt: at(-5), ...more }) as OrgThread;
const withReply = (id: string, min: number, more: Record<string, unknown> = {}) =>
  thread(id, { messages: [{ id: `tm-${id}`, at: at(-30), text: 'Water the beans?', via: 'chat', replies: [{ name: 'A1', id: `rp-${id}`, at: at(-20), filedAt: at(-20), kind: 'answer', text: 'Watered.', from: 'answer', ...snoozed(min) }] }], ...more });

describe('the view reads again at the soonest snooze to end', () => {
  it('a reply snoozed for 10 minutes: at its end', () => {
    expect(nextSnoozeEnd([withReply('a', 10)], NOW)).toBe(Date.parse(at(10)));
  });
  it('the soonest of a thread\'s, a reply\'s and a first post\'s', () => {
    const opener = thread('b', { opener: { from: 'node', at: at(-50), text: 'The plot plan.', ...snoozed(7), replies: [] } });
    expect(nextSnoozeEnd([withReply('a', 10), thread('c', snoozed(30)), opener], NOW)).toBe(Date.parse(at(7)));
  });
  it('a reply snoozed on a closed thread counts (it reads Wait until then); the closed thread\'s own snooze does not', () => {
    const closed = { closed: { how: 'acked', at: at(-1), by: 'human' } };
    expect(nextSnoozeEnd([withReply('a', 12, closed)], NOW)).toBe(Date.parse(at(12)));
    expect(nextSnoozeEnd([thread('d', { ...snoozed(5), ...closed })], NOW)).toBeNull();
  });
  it('ended snoozes and none: nothing to wait for', () => {
    expect(nextSnoozeEnd([withReply('a', -1), thread('e')], NOW)).toBeNull();
    expect(nextSnoozeEnd(null, NOW)).toBeNull();
  });
});
