/**
 * A session's result that names an experiment off in the user's config is refused until it says so
 * (core/experimental-claims.ts). 2026-12-07: "the phone plugin apps are live" while phone_plugin_apps
 * was off in his config. Pure rules first, then the two real chokepoints: the completion route
 * and a reply to a request.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';
vi.mock('../../src/constants.js', () => createMockConstants('experimental-claims'));

import express from 'express';
import request from 'supertest';
import { CONFIG_FILE, WALNUT_HOME } from '../../src/constants.js';
import { EXPERIMENTAL_FEATURES, keepsOwnSwitch } from '../../src/core/experimental.js';
import { admitFlagClaim, claimedButOff, namedExperiments } from '../../src/core/experimental-claims.js';
import { withTestRun } from '../../src/core/test-run.js';
import { taskV1Router } from '../../src/web/routes/task-v1.js';
import { errorHandler } from '../../src/web/middleware/error-handler.js';
import { addTask, getTask } from '../../src/core/task-manager.js';
import { _resetWriteLockForTest } from '../../src/core/config-manager.js';
import { performSessionSend, SendError } from '../../src/core/sessions/session-send-core.js';

const plain = EXPERIMENTAL_FEATURES.filter((f) => !f.default && !keepsOwnSwitch(f.id));
const own = EXPERIMENTAL_FEATURES.find((f) => keepsOwnSwitch(f.id));
const off = plain.find((f) => f.id.includes('_'))!.id;

describe('what a result names', () => {
  const underscored = EXPERIMENTAL_FEATURES.find((f) => f.id.includes('_'))!.id;
  const plainId = EXPERIMENTAL_FEATURES.find((f) => !f.id.includes('_'));
  it('finds an id with an underscore as a whole word only', () => {
    expect(namedExperiments(`the ${underscored} row is live`)).toEqual([underscored]);
    expect(namedExperiments(`flag ${underscored}.`)).toEqual([underscored]);
    expect(namedExperiments(`config.experimental.${underscored}`)).toEqual([underscored]);
    expect(namedExperiments(`${underscored}_more and x${underscored} are other words`)).toEqual([]);
    expect(namedExperiments('no flag here')).toEqual([]);
  });
  it('an id that is no part of a path: a path or file name that holds it is not a claim', () => {
    expect(namedExperiments(`src/web/routes/${underscored}/x.ts and ${underscored}-v1.ts and ${underscored}.test.ts`)).toEqual([]);
  });
  it('an id that is an ordinary word counts only in backticks', () => {
    if (!plainId) return;
    expect(namedExperiments(`fixed the ${plainId.id} list`)).toEqual([]);
    expect(namedExperiments(`\`${plainId.id}\` is live`)).toEqual([plainId.id]);
  });
});

describe('claimedButOff', () => {
  it('flags an off experiment the result names, never one only the evidence names', () => {
    expect(claimedButOff({ result: `${off} is live` }, undefined)).toEqual([off]);
    // Evidence is paths and links: an id in it is no claim.
    expect(claimedButOff({ result: 'shipped', evidence: [`screen of ${off}`] }, {})).toEqual([]);
  });
  it('lets it through when the switch is on, when every experiment is on, or when not_done says it is off', () => {
    expect(claimedButOff({ result: `${off} is live` }, { [off]: true })).toEqual([]);
    expect(claimedButOff({ result: `${off} is live` }, { every_experiment: true })).toEqual([]);
    expect(claimedButOff({ result: `${off} is live`, not_done: [`${off} is off in the user's config`] }, {})).toEqual([]);
  });
  it('an own-switch experiment stays off under Every experiment on, so the claim is still flagged', () => {
    if (!own) return;
    expect(claimedButOff({ result: `${own.id} works` }, { every_experiment: true })).toEqual([own.id]);
  });
  it('an own choice of off wins over Every experiment on', () => {
    expect(claimedButOff({ result: `${off} works` }, { every_experiment: true, [off]: false })).toEqual([off]);
  });
  it('no result, no claim: a question or a note that names a flag is never judged', () => {
    expect(claimedButOff({}, {})).toEqual([]);
    expect(claimedButOff(null, {})).toEqual([]);
  });
  it('covers every registered experiment, so a new one is judged too', () => {
    for (const f of EXPERIMENTAL_FEATURES) {
      const flagged = claimedButOff({ result: `\`${f.id}\` is live` }, { [f.id]: false });
      expect(flagged, f.id).toEqual([f.id]);
    }
  });
});

describe('admitFlagClaim reads the live config', () => {
  beforeEach(async () => { _resetWriteLockForTest(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }); await fs.mkdir(WALNUT_HOME, { recursive: true }); });
  afterEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }); });
  const writeFlags = (experimental: Record<string, boolean>) =>
    fs.writeFile(CONFIG_FILE, `experimental:\n${Object.entries(experimental).map(([k, v]) => `  ${k}: ${v}`).join('\n') || '  {}'}\n`);

  it('refuses a session, never the person, and says how to go on', async () => {
    const fields = { result: `${off} is live` };
    const refused = await admitFlagClaim(fields, { bySession: true });
    expect(refused.ok).toBe(false);
    if (!refused.ok) { expect(refused.flags).toEqual([off]); expect(refused.message).toContain('not_done'); expect(refused.message).toContain('GET /api/config'); }
    expect((await admitFlagClaim(fields, { bySession: false })).ok).toBe(true);
    await writeFlags({ [off]: true });
    expect((await admitFlagClaim(fields, { bySession: true })).ok).toBe(true);
  });
});

describe('where the check does not run', () => {
  beforeEach(async () => { _resetWriteLockForTest(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }); await fs.mkdir(WALNUT_HOME, { recursive: true }); });
  afterEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }); });
  it('a test run is never judged, a real request is', async () => {
    const fields = { result: `${off} is live` };
    expect((await withTestRun('label', () => admitFlagClaim(fields, { bySession: true }))).ok).toBe(true);
    expect((await admitFlagClaim(fields, { bySession: true })).ok).toBe(false);
  });
  it('no result, no judgment, even from a session', async () => {
    expect((await admitFlagClaim({ evidence: [off] }, { bySession: true })).ok).toBe(true);
    expect((await admitFlagClaim(null, { bySession: true })).ok).toBe(true);
  });
});

describe('the two chokepoints', () => {
  beforeEach(async () => { _resetWriteLockForTest(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }); await fs.mkdir(WALNUT_HOME, { recursive: true }); });
  afterEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }); });
  const app = () => { const a = express(); a.use(express.json()); a.use('/api/v1', taskV1Router); a.use(errorHandler); return a; };

  it('POST /tasks/:id/complete from a session: 409 flag_off, the task stays open; naming it in not_done completes as Partial', async () => {
    const task = (await addTask({ title: 'Ship the thing' })).task;
    const refused = await request(app()).post(`/api/v1/tasks/${task.id}/complete`).set('x-walnut-caller-sid', 'sess-worker')
      .send({ result: `${off} is live`, force: true, reason: 'test' });
    expect(refused.status).toBe(409);
    expect(refused.body.error?.code ?? refused.body.code).toBe('flag_off');
    expect((await getTask(task.id)).phase).not.toBe('COMPLETE');
    const told = await request(app()).post(`/api/v1/tasks/${task.id}/complete`).set('x-walnut-caller-sid', 'sess-worker')
      .send({ result: `${off} is live`, not_done: [`${off} is off in the user's config`], force: true, reason: 'test' });
    expect(told.status).toBe(200);
    expect((await getTask(task.id)).phase).toBe('COMPLETE');
  });

  it('an answer to a request (task_send in_reply_to) from a session is judged the same way', async () => {
    const send = (callerSid: string | undefined, not_done?: string[]) => performSessionSend({
      text: 'answer', inReplyTo: 'rq-0123456789ab', callerSid, reply: { result: `${off} is live`, ...(not_done ? { not_done } : {}) },
    } as never);
    const err = await send('sess-worker').catch((e) => e);
    expect(err).toBeInstanceOf(SendError);
    expect(err.code).toBe('flag_off');
    expect(err.statusCode).toBe(409);
    // Said in not_done, or sent by the person: it gets past this check (and fails later on the unknown request).
    for (const e of [await send('sess-worker', [`${off} is off`]).catch((x) => x), await send(undefined).catch((x) => x)]) {
      expect(e).toBeInstanceOf(SendError);
      expect(e.code).toBe('unknown_request');
    }
  });

  it('the person closing it from the web is never judged', async () => {
    const task = (await addTask({ title: 'Ship the thing' })).task;
    const done = await request(app()).post(`/api/v1/tasks/${task.id}/complete`).send({ result: `${off} is live` });
    expect(done.status).not.toBe(409);
  });
});
