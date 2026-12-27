/**
 * thread_update reads known: true as "all" (2026-11-23: a node sent known: true and was refused
 * bad_request, then gave up closing his cards). The op's input accepts it; the handler sends "all".
 */
import { describe, it, expect } from 'vitest'
import { z } from 'zod'
import { getOp } from '../../src/ops/index.js'

describe('thread_update known', () => {
  it('takes true as "all", and still refuses a word that is neither', () => {
    const input = z.object(getOp('thread_update')!.input as z.ZodRawShape)
    expect(input.safeParse({ id: 'th-aaaaaaaaaaaa', known: true }).success).toBe(true)
    expect(input.safeParse({ id: 'th-aaaaaaaaaaaa', known: 'all' }).success).toBe(true)
    expect(input.safeParse({ id: 'th-aaaaaaaaaaaa', known: false }).success).toBe(false)
    expect(input.safeParse({ id: 'th-aaaaaaaaaaaa', known: 'yes' }).success).toBe(false)
  })

  it('the handler sends "all" for true', async () => {
    const op = getOp('thread_update')!
    let sent: Record<string, unknown> | null = null
    const call = async (_m: string, path: string, body?: unknown) => {
      if (path.startsWith('/tasks/') && path.includes('/threads/')) { sent = body as Record<string, unknown>; return { thread: { id: 'th-aaaaaaaaaaaa', title: 'x', state: 'answered' } } }
      return { task: { id: 'lead-1' } }
    }
    await (op.handler as (a: unknown, c: unknown) => Promise<unknown>)({ id: 'th-aaaaaaaaaaaa', known: true, task: 'lead-1' }, call).catch(() => undefined)
    expect(sent).toMatchObject({ known: 'all' })
  })

  it('takes waiting (the status question\'s word) as pending, and still refuses a word that is no state', async () => {
    const input = z.object(getOp('thread_update')!.input as z.ZodRawShape)
    expect(input.safeParse({ id: 'th-aaaaaaaaaaaa', state: 'waiting' }).success).toBe(true)
    expect(input.safeParse({ id: 'th-aaaaaaaaaaaa', state: 'closed' }).success).toBe(false)
    const op = getOp('thread_update')!
    let sent: Record<string, unknown> | null = null
    const call = async (_m: string, path: string, body?: unknown) => {
      if (path.includes('/threads/')) { sent = body as Record<string, unknown>; return { thread: { id: 'th-aaaaaaaaaaaa', title: 'x', state: 'pending' } } }
      return { task: { id: 'lead-1' } }
    }
    await (op.handler as (a: unknown, c: unknown) => Promise<unknown>)({ id: 'th-aaaaaaaaaaaa', state: 'waiting', task: 'lead-1' }, call).catch(() => undefined)
    expect(sent).toMatchObject({ state: 'pending' })
  })

  it('words while the work goes on are his to read unless it says needs nothing, as on a card line; with no words it says nothing of them', async () => {
    const op = getOp('thread_update')!
    const send = async (args: Record<string, unknown>) => {
      let sent: Record<string, unknown> = {}
      const call = async (_m: string, path: string, body?: unknown) => {
        if (path.includes('/threads/')) { sent = body as Record<string, unknown>; return { thread: { id: 'th-aaaaaaaaaaaa', title: 'x', state: 'working' } } }
        return { task: { id: 'lead-1' } }
      }
      await (op.handler as (a: unknown, c: unknown) => Promise<unknown>)({ id: 'th-aaaaaaaaaaaa', task: 'lead-1', ...args }, call).catch(() => undefined)
      return [sent.state, sent.news, sent.needs]
    }
    const reply = 'Nine plums froze.'
    expect(await send({ state: 'wip', reply })).toEqual(['working', true, undefined])
    expect(await send({ state: 'wip', needs: 'you', reply })).toEqual(['working', true, undefined])
    expect(await send({ state: 'snoozed', reply })).toEqual(['pending', true, undefined])
    expect(await send({ state: 'wip', needs: 'nothing', reply })).toEqual(['working', undefined, undefined])
    expect(await send({ state: 'wip', tldr: 'Digging' })).toEqual(['working', undefined, undefined])
    expect(await send({ state: 'done', reply })).toEqual(['answered', undefined, undefined])
  })

  it('thread_split reads into as merge_into', () => {
    expect(getOp('thread_split')!.renamedInput).toEqual(expect.arrayContaining([{ from: 'into', to: 'merge_into' }]))
  })
})
