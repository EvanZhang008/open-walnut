/**
 * A thread's requests as the cards' Tree reads them (web/src/components/org/request-view-model.ts
 * entriesOf): his words drawn before the server files them make no request of their own on a numbered
 * thread. Invented garden data.
 */
import { describe, expect, it } from 'vitest';
import { entriesOf } from '../../web/src/components/org/request-view-model';
import { heardOn } from '../../web/src/components/org/thread-drawn-now';
import type { OrgThread } from '../../web/src/api/org-threads';

import type { ThreadReply } from '../../src/core/org/thread-requests';

const NOW = Date.parse('2026-12-09T12:00:00Z');
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString();

function reply(name: string, minAgo: number, kind: ThreadReply['kind'], text: string, more: Partial<ThreadReply> = {}): ThreadReply {
  return { name, at: at(minAgo), filedAt: at(minAgo), kind, text, from: 'answer', ...more };
}

type Msg = OrgThread['messages'][number] & { req?: number; round?: string; replies?: ThreadReply[]; readable?: unknown };
function thread(id: string, msgs: Msg[], more: Partial<OrgThread> & { tno?: number } = {}): OrgThread {
  return { id, title: `Thread ${id}`, state: 'answered', messages: msgs, createdAt: at(600), updatedAt: at(1), ...more } as OrgThread;
}
const msg = (id: string, minAgo: number, text: string, more: Partial<Msg> = {}): Msg => ({ id, at: at(minAgo), text, via: 'chat', ...more });

describe('a thread\'s requests', () => {
  it('his words drawn before the server files them (heardOn) make no request on a numbered thread, so nothing appears and leaves again', () => {
    const t = thread('th-roses', [
      msg('tm-1', 300, 'Which roses survive clay soil?', { req: 57, round: 'A', replies: [reply('A1', 200, 'answer', 'Morden Blush.')] }),
      msg('tm-2', 50, 'How much compost for the whole bed?', { req: 58, round: 'B', replies: [reply('B1', 40, 'ask', 'Order 180 litres or 240?', { from: 'ask', options: ['180 litres', '240 litres'] })] }),
    ], { state: 'needs', tno: 12 });
    const before = entriesOf(t).map((e) => e.key);
    for (const words of ['180 litres', 'Do the climbers need the same compost?']) {
      const drawn = heardOn(t, undefined, words, at(0));
      expect(drawn.messages.length, 'heardOn draws his words on the thread').toBe(3);
      expect(entriesOf(drawn).map((e) => e.key), `"${words}" before the server answers`).toEqual(before);
    }
    // A thread written before numbers keeps the old reading: his words are their own exchange at once.
    const old = thread('th-old', [msg('tm-1', 300, 'Water the tulips?', { answer: { text: 'Done.', at: at(200) } } as Partial<Msg>)]);
    expect(entriesOf(heardOn(old, undefined, 'And the lilies?', at(0))).length).toBe(entriesOf(old).length + 1);
  });
});
