/**
 * Where a chat card's thread is when the chat's own list does not hold it (web thread-elsewhere.ts).
 * 2026-12-22: a lead answered on a subtask's live thread, and the card's head read "No longer kept"
 * over "A thread": the chat's list was read as if it held every thread. Only the server, which looks
 * on every task, may say a thread is gone.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { placeOf } from '../../web/src/components/sessions/thread-elsewhere'
import { threadNow } from '../../web/src/components/sessions/hidden-card-lines-model'
import { AWAY_FOOTS, GONE_TITLE } from '../../web/src/components/sessions/chat-thread-card-model'

const A = 'th-0a1b2c3d4e5f'
const B = 'th-0a1b2c3d4e60'
const away = threadNow(A, []).thread

describe('where a thread the chat does not list is', () => {
  it('another task\'s own: its task, under the id it has there now', () => {
    expect(placeOf(away, 'task-lead', { id: A, task_id: 'task-child', thread_id: A })).toEqual({ id: A, node: 'task-child', held: true })
    expect(placeOf(away, 'task-lead', { id: A, task_id: 'task-child', thread_id: B })).toEqual({ id: B, node: 'task-child', held: true })
  })
  it('this chat\'s own, filed since its list was read: no other task named', () => {
    expect(placeOf(away, 'task-lead', { id: A, task_id: 'task-lead', thread_id: A })).toEqual({ id: A })
  })
  it('not answered yet, or the lookup failed: still away, never gone', () => {
    expect(placeOf(away, 'task-lead', undefined)).toEqual({ id: A, away: true })
  })
  it('gone only by the server\'s answer: no task holds it, or its task was deleted', () => {
    expect(placeOf(away, 'task-lead', { id: A })).toEqual({ id: A, gone: true })
    expect(placeOf(away, 'task-lead', { id: A, gone: true })).toEqual({ id: A, gone: true })
  })
  it('one that moved on from where its record says is followed; with no answer it stays there', () => {
    expect(placeOf({ id: A, node: 'task-x' }, 'task-lead', { id: A, task_id: 'task-y', thread_id: B })).toEqual({ id: B, node: 'task-y' })
    expect(placeOf({ id: A, node: 'task-x' }, 'task-lead', undefined)).toEqual({ id: A, node: 'task-x' })
    expect(placeOf({ id: A }, 'task-lead', { id: A })).toEqual({ id: A })
    expect(placeOf({ id: A, node: 'task-x' }, 'task-lead', { id: A })).toEqual({ id: A, node: 'task-x' })
  })
})

describe('class guard: no page code calls a thread gone by itself', () => {
  const SRC = join(__dirname, '../../web/src')
  const files = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f))
  const code = (f: string) => readFileSync(join(SRC, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
  it('a thread is made `gone` in one place, from the lookup\'s answer', () => {
    const makers = files.filter((f) => /^components\/(sessions|org)\//.test(f) && /\bid\b[^{}\n]*,\s*gone:\s*true/.test(code(f)))
    expect(makers).toEqual(['components/sessions/thread-elsewhere.ts'])
  })
  it('no words on the page say a thread is no longer kept', () => {
    expect(files.filter((f) => /^components\/(sessions|org|common)\//.test(f) && /no longer kept/i.test(code(f)))).toEqual([])
    expect(`${AWAY_FOOTS.gone.words} ${GONE_TITLE}`).not.toMatch(/kept/i)
  })
})
