/**
 * The threads that wait on the user for a task (src/core/sessions/owed-waits.ts; 2026-11-16: a worker
 * sent to look at a new document found an invoice to pay and completed, while its lead's thread asking
 * the user "pay it?" named that worker, so nobody was left to pay).
 */
import { describe, expect, it } from 'vitest'
import { threadItemText, threadNamesTask } from '../../src/core/sessions/owed-waits.js'
import { threadAskText } from '../../src/core/org/thread-task-ask.js'

// The lead's thread: "You decide: release version 4 today or not?" (as escapes: the repo keeps code ASCII)
const THREAD_ASK_ZH = '\u8981\u4f60\u5b9a\uff1a\u7b2c 4 \u7248\u4eca\u5929\u53d1\u4e0d\u53d1\uff1f'

describe('a lead\'s thread waiting on the user for this task', () => {
  const base = { id: 'th-1', title: 'Print shop invoice', state: 'needs' as const, messages: [], createdAt: '', updatedAt: '', by: 'task:lead' }
  it('is about it by its ask owner or its opener\'s ref; by its tasks only from a lead above it, only while open and waiting on him', () => {
    const on = (node = 'lead', openIds: string[] = ['t1', 't2']) => ({ node, chain: new Set(['lead']), open: (id: string) => openIds.includes(id) })
    // A lead's thread above it that went to it alone; one that went to several holds the last one open.
    expect(threadNamesTask({ ...base, tasks: ['t1'] }, 't1', on())).toBe(true)
    expect(threadNamesTask({ ...base, tasks: ['t1', 't2'] }, 't1', on())).toBe(false)
    expect(threadNamesTask({ ...base, tasks: ['t1', 't2'] }, 't1', on('lead', ['t1']))).toBe(true)
    // Not a node above it, nor a list alone.
    expect(threadNamesTask({ ...base, tasks: ['t1'] }, 't1', on('main'))).toBe(false)
    expect(threadNamesTask({ ...base, tasks: ['t1'] }, 't1')).toBe(false)
    expect(threadNamesTask({ ...base, askOwner: { task: 't1', at: '' } }, 't1')).toBe(true)
    expect(threadNamesTask({ ...base, opener: { text: 'x', at: '', from: 'task', by: 'task:lead', ref: 't1' } } as never, 't1')).toBe(true)
    expect(threadNamesTask({ ...base, tasks: ['t2'] }, 't1')).toBe(false)
    expect(threadNamesTask({ ...base, state: 'answered', askOwner: { task: 't1', at: '' } } as never, 't1')).toBe(false)
    expect(threadNamesTask({ ...base, askOwner: { task: 't1', at: '' }, closed: { at: '', by: 'human', how: 'acked' } } as never, 't1')).toBe(false)
  })

  it('its item is what it asks him, in its own words (so the thread folds into the task\'s ask), else its title', () => {
    expect(threadItemText({ ...base, reply: `${THREAD_ASK_ZH} More detail.` }, threadAskText)).toBe(threadAskText({ reply: `${THREAD_ASK_ZH} More detail.` }))
    expect(threadItemText({ ...base, ask: 'Pay the print shop invoice?' }, threadAskText)).toBe('Pay the print shop invoice?')
    expect(threadItemText(base, threadAskText)).toBe('Answer the thread "Print shop invoice"')
  })
})
