/**
 * A replica keeps no Threads, so every Threads route of a task answers 503 primary_only there (the
 * phone tries again), whatever its own task copy says of the task. 2026-12-25: an Acknowledge on the
 * phone met the companion for a moment, whose copy knew no lead, and was refused with a final 409.
 */
import { expect, it, vi } from 'vitest'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())
vi.mock('../../../src/core/server-role.js', async (orig) => ({ ...(await orig<object>()), isFollower: () => true }))

const { orgThreadsV1Router } = await import('../../../src/web/routes/org-threads-v1.js')
const { threadQuestionLinesV1Router } = await import('../../../src/web/routes/thread-question-lines-v1.js')
const app = express().use(express.json()).use('/api/v1', threadQuestionLinesV1Router).use('/api/v1', orgThreadsV1Router)

type Layer = { route?: { path: string; methods: Record<string, boolean> } }
const calls = [orgThreadsV1Router, threadQuestionLinesV1Router].flatMap((r) => (r as unknown as { stack: Layer[] }).stack).flatMap((l) => {
  const r = l.route
  return r?.path.startsWith('/tasks/:id/threads')
    ? Object.keys(r.methods).map((m) => [m, r.path.replace(':id', 't1').replace(':thread', 'th-abcdef123456').replace(':messageId', 'qm-1')] as const)
    : []
})

it('the walk finds the routes', () => expect(calls.length).toBeGreaterThan(6))

it.each(calls)('%s %s on a replica: 503, try again', async (method, path) => {
  const r = await (request(app) as unknown as Record<string, (p: string) => request.Test>)[method](`/api/v1${path}`).send({})
  expect(r.status).toBe(503)
  expect(r.body.error?.code ?? r.body.code).toBe('primary_only')
})
