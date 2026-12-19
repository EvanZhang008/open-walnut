/**
 * His new words a write filed on a node's threads (src/core/org/thread-below-heard.ts hisNewWords):
 * what a request's readable version is made from (threads_request_readable). His chat, follow-up and
 * letter words, and a post he made now; never an agent's reply, a split, an import or what was there.
 * Pure. Invented garden data.
 */
import { describe, it, expect } from 'vitest';
import { hisNewWords } from '../../../src/core/org/thread-below-heard.js';
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js';

const MIN = 60_000;

describe('his new words a write filed', () => {
  const T0 = Date.parse('2026-12-08T09:00:00.000Z')
  const at = (m: number) => new Date(T0 + m * MIN).toISOString()
  const f = (messages: OrgThread['messages']): ThreadsFile => ({ version: 1, taskId: 'task-beds', threads: [{ id: 'th-rhubarb', title: 'Rhubarb bed', state: 'working', createdAt: at(0), updatedAt: at(0), messages } as OrgThread] })
  const m = (id: string, via: string, extra: Record<string, unknown> = {}) => ({ id, at: at(1), text: `Words of ${id}`, via, ...extra }) as OrgThread['messages'][number]

  it('his chat, follow-up and letter words, and a post he made now; never an agent\'s reply, a split, an import or what was there', () => {
    const before = f([m('tm-0', 'chat')])
    const after = f([m('tm-0', 'chat'), m('tm-1', 'chat'), m('tm-2', 'follow-up'), m('tm-3', 'letter'), m('tm-4', 'import'), m('tm-5', 'split'),
      m('tm-6', 'chat', { delivery: { state: 'pending', by: 'task:task-plan' } }), m('tm-7', 'chat', { mergedFrom: 'th-other' }), m('tm-8', 'chat', { delivery: { state: 'pending' } })])
    expect(hisNewWords(before, after).map((x) => x.messageId)).toEqual(['tm-1', 'tm-2', 'tm-3', 'tm-8'])
    expect(hisNewWords(before, after, true).map((x) => x.messageId)).toEqual(['tm-1', 'tm-2', 'tm-3', 'tm-4', 'tm-8'])
  })
})
