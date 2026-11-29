/**
 * GET /api/leader/agents-follow (src/web/routes/agents-follow.ts): answered while the permit runs or the experiment
 * switchable_leader is on, else 404 (Settings' card reads that as no card); it names the switch this machine was
 * promoted by and this machine; POST /unread says five minutes of failed reads in the log, as an error, once per call.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-agents-follow-route'));

import express from 'express';
import request from 'supertest';
import { WALNUT_HOME } from '../../../src/constants.js';
import { updateConfig } from '../../../src/core/config-manager.js';
import { agentsFollowRouter } from '../../../src/web/routes/agents-follow.js';
import { log } from '../../../src/logging/index.js';

let permit = false;
function app() {
  const a = express();
  a.use(express.json());
  a.use('/api/leader', agentsFollowRouter(() => permit));
  return a;
}
const dir = () => path.join(WALNUT_HOME, 'local', 'leader-switch');

beforeEach(async () => {
  permit = false;
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true });
  fs.mkdirSync(dir(), { recursive: true });
  await updateConfig({ experimental: { switchable_leader: false } } as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true });
});

describe('/api/leader/agents-follow', () => {
  it('is not there with neither the permit nor the experiment', async () => {
    expect((await request(app()).get('/api/leader/agents-follow')).status).toBe(404);
    expect((await request(app()).post('/api/leader/agents-follow/unread').send({})).status).toBe(404);
  });

  it('answers with the experiment on: no switch, then the switch with its machines and when, and the record', async () => {
    await updateConfig({ experimental: { switchable_leader: true } } as never);
    const none = await request(app()).get('/api/leader/agents-follow');
    expect(none.status).toBe(200);
    expect(none.body).toMatchObject({ follow: null, current: null, here: { mac: process.platform === 'darwin' } });
    expect(typeof none.body.here.name).toBe('string');

    fs.writeFileSync(path.join(dir(), 'promoted.json'), JSON.stringify({ switchId: 'sw-1', state: 'led', from: 'm-old', to: 'm-new', oldMachineHost: 'studio', at: '2026-11-29T05:40:00.000Z' }));
    fs.writeFileSync(path.join(dir(), 'agents-follow.json'), JSON.stringify({ switchId: 'sw-1', oldMachine: 'studio', startedAt: 'x', nodes: [] }));
    const res = await request(app()).get('/api/leader/agents-follow');
    expect(res.body.current).toEqual({ switchId: 'sw-1', state: 'led', from: 'm-old', to: 'm-new', oldMachineHost: 'studio', at: '2026-11-29T05:40:00.000Z' });
    expect(res.body.follow).toMatchObject({ switchId: 'sw-1', nodes: [] });

    // A record that cannot be read is said, never taken for none.
    fs.writeFileSync(path.join(dir(), 'agents-follow.json'), '{"switchId": "sw-1", "nod');
    const torn = await request(app()).get('/api/leader/agents-follow');
    expect(torn.body.follow).toBeNull();
    expect(torn.body.error).toContain('could not be parsed');
  });

  it('answers while the permit runs, the experiment off', async () => {
    permit = true;
    expect((await request(app()).get('/api/leader/agents-follow')).status).toBe(200);
  });

  it('five minutes of failed reads are logged as an error, so Walnut Health shows them', async () => {
    await updateConfig({ experimental: { switchable_leader: true } } as never);
    const said = vi.spyOn(log.session, 'error').mockImplementation(() => {});
    const res = await request(app()).post('/api/leader/agents-follow/unread').send({ switchId: 'sw-1', since: '2026-11-29T05:40:00.000Z', why: 'no_answer' });
    expect(res.body).toEqual({ ok: true });
    expect(said).toHaveBeenCalledTimes(1);
    expect(said.mock.calls[0]![1]).toEqual({ switchId: 'sw-1', since: '2026-11-29T05:40:00.000Z', why: 'no_answer' });
  });
});
