/**
 * A save of a person's text names the text it was made from (`expectedHash`): another writer's newer
 * text is never written over (2026-12-23: a save sent again after a restart took out what an agent wrote
 * meanwhile). The check runs inside the write's own lock (src/core/text-version.ts), so of two writers
 * from one version exactly one lands.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-text-version'));

import express from 'express';
import request from 'supertest';
import { tasksRouter } from '../../../src/web/routes/tasks.js';
import { sessionsRouter } from '../../../src/web/routes/sessions.js';
import { sessionLifecycleV1Router } from '../../../src/web/routes/session-lifecycle-v1.js';
import { taskV1Router } from '../../../src/web/routes/task-v1.js';
import { apiV1Router } from '../../../src/web/routes/api-v1.js';
import { errorHandler } from '../../../src/web/middleware/error-handler.js';
import { addTask, getTask, updateNote, _resetForTesting } from '../../../src/core/task-manager.js';
import { closeDb } from '../../../src/core/task-db.js';
import { closeDb as closeSessionDb } from '../../../src/core/session-db.js';
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { closeOriginals, maskRemembering } from '../../../src/core/credential-originals.js';
import Database from '../../../src/lib/sqlite.js';
import { computeContentHash } from '../../../src/utils/file-ops.js';
import { WALNUT_HOME } from '../../../src/constants.js';

const app = express();
app.use(express.json());
app.use('/api/tasks', tasksRouter);
app.use('/api/sessions', sessionsRouter);
app.use('/api/v1', sessionLifecycleV1Router);
app.use('/api/v1', taskV1Router);
app.use('/api/v1', apiV1Router);
app.use(errorHandler);

const reset = async () => {
  closeDb();
  closeSessionDb();
  closeOriginals();
  _resetSessionTrackerForTesting();
  _resetForTesting();
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
};
beforeEach(reset);
afterEach(reset);

const SID = 'text-version-session';
/** One text of each kind: how it is saved, and how it is read back. */
interface Kind { save: (text: string, expectedHash?: string) => Promise<{ status: number; body: Record<string, unknown> }>; now: () => Promise<string> }
const KINDS: Record<string, () => Promise<Kind>> = Object.fromEntries((['/api', '/api/v1'] as const).flatMap((api) => [
  ...(['note', 'description', 'summary'] as const).map((field) => [`a task's ${field} through PUT ${api}`, async () => {
    const { task } = await addTask({ title: 'A task' });
    return {
      save: async (content: string, expectedHash?: string) => request(app).put(`${api}/tasks/${task.id}/${field}`).send({ content, expectedHash }),
      now: async () => (await getTask(task.id))[field] ?? '',
    };
  }] as const),
  [`a session note through ${api}`, async () => {
    await createSessionRecord(SID, (await addTask({ title: 'A task' })).task.id, 'P');
    return {
      save: async (human_note: string, expectedHash?: string) => request(app).patch(`${api}/sessions/${SID}`).send({ human_note, expectedHash }),
      now: async () => (await getSessionByClaudeId(SID))?.human_note ?? '',
    };
  }] as const,
  ...(api === '/api/v1' ? [['a task\'s description through PATCH /api/v1', async () => {
    const { task } = await addTask({ title: 'A task' });
    return {
      save: async (description: string, expectedHash?: string) => request(app).patch(`/api/v1/tasks/${task.id}`).send({ description, expectedHash }),
      now: async () => (await getTask(task.id)).description ?? '',
    };
  }] as const] : []),
]));

describe.each(Object.keys(KINDS))('%s', (name) => {
  let kind: Kind;
  beforeEach(async () => { kind = await KINDS[name]!(); });

  it('is written over the version it was made from, the empty one included', async () => {
    expect((await kind.save('one', computeContentHash(''))).status).toBe(200);
    expect((await kind.save('one two\n', computeContentHash('one'))).status).toBe(200);
    expect(await kind.now()).toBe('one two\n');
  });

  it('is refused over another one, with the text there now', async () => {
    await kind.save('old');
    await kind.save('from the agent');
    const res = await kind.save('mine', computeContentHash('old'));
    expect(res.status).toBe(409);
    // /api/v1 keeps its own error shape: the code inside `error`, the rest beside it.
    expect(typeof res.body.error === 'string' ? res.body.code : (res.body.error as { code?: string }).code).toBe('conflict');
    expect(res.body).toMatchObject({ currentHash: computeContentHash('from the agent'), serverContent: 'from the agent' });
    expect(await kind.now()).toBe('from the agent');
  });

  it('is written as before when it names no version, as an app from before versions saves it', async () => {
    await kind.save('old');
    expect((await kind.save('mine')).status).toBe(200);
    expect((await kind.save('mine again', '')).status).toBe(200);
    expect(await kind.now()).toBe('mine again');
  });

  it('sent again after its answer was lost is no conflict with itself', async () => {
    await kind.save('old');
    for (let i = 0; i < 2; i++) expect((await kind.save('mine', computeContentHash('old'))).status).toBe(200);
    expect(await kind.now()).toBe('mine');
  });

  it('of two writers from one version, one lands and the other is told', async () => {
    await kind.save('old');
    const texts = Array.from({ length: 8 }, (_, i) => `writer ${i}`);
    const answers = await Promise.all(texts.map((t) => kind.save(t, computeContentHash('old'))));
    expect(answers.map((a) => a.status).sort()).toEqual([200, ...Array(7).fill(409)]);
    const landed = texts[answers.findIndex((a) => a.status === 200)]!;
    expect(await kind.now()).toBe(landed);
    for (const a of answers) if (a.status === 409) expect(a.body.serverContent).toBe(landed);
  });
});

it.each(['/api', '/api/v1'])('a task\'s save through %s answers with the hash of the text as stored', async (api) => {
  const { task } = await addTask({ title: 'A task' });
  for (const field of ['note', 'description', 'summary'] as const) {
    const res = await request(app).put(`${api}/tasks/${task.id}/${field}`).send({ content: `${field}\n` });
    expect(res.body.task.id).toBe(task.id);
    expect(res.body.contentHash).toBe(computeContentHash((await getTask(task.id))[field]!));
  }
});

it('a v1 PATCH refused for its description writes none of its fields; without a description it answers no hash', async () => {
  const { task } = await addTask({ title: 'A task' });
  await request(app).put(`/api/tasks/${task.id}/description`).send({ content: 'from the agent' });
  const patch = (body: Record<string, unknown>) => request(app).patch(`/api/v1/tasks/${task.id}`).send(body);
  expect((await patch({ title: 'Renamed', description: 'mine', expectedHash: computeContentHash('old') })).status).toBe(409);
  expect(await getTask(task.id)).toMatchObject({ title: 'A task', description: 'from the agent' });
  const ok = await patch({ description: 'mine', expectedHash: computeContentHash('from the agent') });
  expect(ok.body.contentHash).toBe(computeContentHash('mine'));
  expect((await patch({ priority: 'important' })).body).not.toHaveProperty('contentHash');
});

it('a note written by an agent between the read and the save is not taken out', async () => {
  const { task } = await addTask({ title: 'A task' });
  await updateNote(task.id, 'read');
  await updateNote(task.id, 'read\n\nadded by the agent', { keepEntries: true });
  const res = await request(app).put(`/api/tasks/${task.id}/note`).send({ content: 'read, mine', expectedHash: computeContentHash('read') });
  expect(res.status).toBe(409);
  expect((await getTask(task.id)).note).toContain('added by the agent');
});

it.each(['note', 'summary'] as const)('a refused save leaves the kept original of a masked line in the stored %s', async (field) => {
  const originals = () => {
    const d = new Database(path.join(WALNUT_HOME, 'credential-originals.sqlite'), { readonly: true });
    try { return d.prepare('SELECT field, original, masked FROM originals').all(); } finally { d.close(); }
  };
  const { task } = await addTask({ title: 'A task' });
  const save = (content: string, expectedHash?: string) => request(app).put(`/api/tasks/${task.id}/${field}`).send({ content, expectedHash });
  await save('old');
  const invented = 'Larch-Oak-42!';
  const masked = maskRemembering(`the login password: ${invented} for staging`);
  expect(masked).not.toContain(invented);
  await save(masked);
  const kept = originals();
  expect(kept).toHaveLength(1);
  expect((await save('old, mine', computeContentHash('old'))).status).toBe(409);
  expect((await getTask(task.id))[field]).toBe(masked);
  expect(originals()).toEqual(kept);
});

describe('a session patch', () => {
  beforeEach(async () => {
    await createSessionRecord(SID, (await addTask({ title: 'A task' })).task.id, 'P');
    await updateSessionRecord(SID, { human_note: 'from the agent' });
  });

  it('refused for its note writes none of its fields', async () => {
    const res = await request(app).patch(`/api/sessions/${SID}`).send({ title: 'Renamed', human_note: 'mine', expectedHash: computeContentHash('old') });
    expect(res.status).toBe(409);
    expect((await getSessionByClaudeId(SID))?.title).not.toBe('Renamed');
  });

  it('the companion kept while the Mac was away writes over nothing written here since', async () => {
    const { handleSessionControlRelay } = await import('../../../src/core/sessions/session-controls.js');
    const relay = (params: Record<string, unknown>) => handleSessionControlRelay('patch', SID, params);
    expect(await relay({ human_note: 'mine', title: 'Renamed', note_from: { text: 'old' } })).toMatchObject({ ok: true, result: { session: { human_note: 'mine\nfrom the agent', title: 'Renamed' } } });
    // One that is not a kept one is a live write, as before.
    expect(await relay({ human_note: 'live' })).toMatchObject({ ok: true, result: { session: { human_note: 'live' } } });
  });

  it('refuses a version it could not judge in the same write', async () => {
    const res = await request(app).patch(`/api/sessions/${SID}`).send({ human_note: 'mine', thread_anchors: [], expectedHash: computeContentHash('from the agent') });
    expect(res.status).toBe(400);
    expect((await getSessionByClaudeId(SID))?.human_note).toBe('from the agent');
  });
});
