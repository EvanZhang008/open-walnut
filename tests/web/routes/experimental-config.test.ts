import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import express from 'express';
import request from 'supertest';
import { createMockConstants } from '../../helpers/mock-constants.js';
vi.mock('../../../src/constants.js', () => createMockConstants());
import { CONFIG_FILE, WALNUT_HOME } from '../../../src/constants.js';
import { configRouter } from '../../../src/web/routes/config.js';
import { consoleV1Router } from '../../../src/web/routes/console-v1.js';
import { errorHandler } from '../../../src/web/middleware/error-handler.js';
import { _resetWriteLockForTest } from '../../../src/core/config-manager.js';
import { withTestRun } from '../../../src/core/test-run.js';
import { _resetTestRunPrefsForTest } from '../../../src/core/test-run-prefs.js';
import { bus } from '../../../src/core/event-bus.js';
import { EXPERIMENTAL_FEATURES, GRADUATED_EXPERIMENTS, keepsOwnSwitch } from '../../../src/core/experimental.js';

function app(label?: string) {
  const a = express(); a.use(express.json());
  a.use((req, res, next) => withTestRun(label, next));
  a.use('/api/config', configRouter); a.use('/api/v1', consoleV1Router); a.use(errorHandler); return a;
}
// A person's own config, read and written as it is: none of the test runs' default experiments (vitest.config.ts WALNUT_EXPERIMENTS_ON).
const runDefault = process.env.WALNUT_EXPERIMENTS_ON;
beforeEach(async () => { delete process.env.WALNUT_EXPERIMENTS_ON; _resetWriteLockForTest(); _resetTestRunPrefsForTest(); await fs.mkdir(WALNUT_HOME, { recursive: true }); });
afterEach(async () => {
  if (runDefault === undefined) delete process.env.WALNUT_EXPERIMENTS_ON; else process.env.WALNUT_EXPERIMENTS_ON = runDefault;
  vi.restoreAllMocks(); await fs.rm(WALNUT_HOME, { recursive: true, force: true });
});

describe('experimental config writes', () => {
  it('persists explicit choices and unknown boolean flags, leaving unrelated config intact', async () => {
    await request(app()).put('/api/config').send({ user: { name: 'Ada' } }).expect(200);
    await request(app()).put('/api/config').send({ experimental: { leader_status_follows_workers: true, future_flag: false } }).expect(200);
    const c = (await request(app()).get('/api/config')).body.config;
    expect(c.experimental).toEqual({ leader_status_follows_workers: true, future_flag: false });
    expect(c.user.name).toBe('Ada');
    await request(app()).put('/api/config').send({ experimental: { leader_status_follows_workers: false } }).expect(200);
    expect((await request(app()).get('/api/config')).body.config.experimental.leader_status_follows_workers).toBe(false);
  });
  it.each([null, [], 'true', { leader_status_follows_workers: 1 }])('refuses malformed flags %j without saving', async (experimental) => {
    await request(app()).put('/api/config').send({ experimental }).expect(400);
    await expect(fs.stat(CONFIG_FILE)).rejects.toThrow();
  });
  it('test preferences read their override but never write disk or announce a global change', async () => {
    await request(app()).put('/api/config').send({ experimental: { leader_status_follows_workers: false, future_flag: true } }).expect(200);
    const before = await fs.readFile(CONFIG_FILE, 'utf8');
    const spy = vi.spyOn(bus, 'emit');
    await request(app('test-a')).put('/api/config').send({ experimental: { leader_status_follows_workers: true } }).expect(200);
    expect((await request(app('test-a')).get('/api/config')).body.config.experimental).toEqual({ leader_status_follows_workers: true, future_flag: true });
    expect((await request(app('test-b')).get('/api/config')).body.config.experimental.leader_status_follows_workers).toBe(false);
    expect((await request(app()).get('/api/config')).body.config.experimental.leader_status_follows_workers).toBe(false);
    expect(await fs.readFile(CONFIG_FILE, 'utf8')).toBe(before);
    expect(spy.mock.calls.filter(([event]) => event.name === 'config:changed')).toHaveLength(0);
  });

  describe('GET /api/config says which switches are in force (experimentalEffective)', () => {
    const effective = async (label?: string) => (await request(app(label)).get('/api/config')).body.experimentalEffective as Record<string, boolean>;
    const stored = async (label?: string) => (await request(app(label)).get('/api/config')).body.config.experimental as Record<string, boolean> | undefined;
    const own = EXPERIMENTAL_FEATURES.find((f) => keepsOwnSwitch(f.id));
    const plain = EXPERIMENTAL_FEATURES.filter((f) => !keepsOwnSwitch(f.id) && !f.default);

    it('lists every registered experiment, on or off, with nothing stored', async () => {
      const flags = await effective();
      for (const f of EXPERIMENTAL_FEATURES) expect(flags[f.id], f.id).toBe(f.default === true);
      for (const id of GRADUATED_EXPERIMENTS) expect(flags[id], id).toBe(true);
    });

    it('with Every experiment on, the stored map stays small and the effective one has every switch', async () => {
      await request(app()).put('/api/config').send({ experimental: { every_experiment: true } }).expect(200);
      expect(await stored()).toEqual({ every_experiment: true });
      const flags = await effective();
      expect(plain.length).toBeGreaterThan(0);
      for (const f of plain) expect(flags[f.id], f.id).toBe(true);
      if (own) expect(flags[own.id], own.id).toBe(false);
    });

    it('an experiment\'s own choice wins over Every experiment on, in both directions', async () => {
      const [off] = plain;
      await request(app()).put('/api/config').send({ experimental: { every_experiment: true, [off.id]: false } }).expect(200);
      expect((await effective())[off.id]).toBe(false);
      if (own) {
        await request(app()).put('/api/config').send({ experimental: { [own.id]: true } }).expect(200);
        expect((await effective())[own.id]).toBe(true);
      }
    });

    it('agrees with what the phone reads from /api/v1/config, for every kind of stored choice', async () => {
      const [off] = plain;
      for (const experimental of [{ every_experiment: true }, { every_experiment: true, [off.id]: false }, { [off.id]: true, future_flag: true }]) {
        await fs.rm(CONFIG_FILE, { force: true });
        await request(app()).put('/api/config').send({ user: { name: 'Ada' }, experimental }).expect(200);
        const v1 = (await request(app()).get('/api/v1/config')).body.config.experimental;
        const { threads_light_card, ...rest } = await effective();
        const { threads_light_card: shared, threads_light_card_phone: before, threads_light_card_phone_2: phone, ...v1Rest } = v1;
        expect(v1Rest, JSON.stringify(experimental)).toEqual(rest);
        expect([shared, before, phone]).toEqual([false, false, threads_light_card]);
      }
    });

    it('tells the installed phones that draw the new Threads look wrong that it is off while it is on, and its real value under the name the repaired app reads', async () => {
      await request(app()).put('/api/config').send({ experimental: { threads_light_card: true } }).expect(200);
      const v1 = (await request(app()).get('/api/v1/config')).body.config.experimental;
      expect([v1.threads_light_card, v1.threads_light_card_phone, v1.threads_light_card_phone_2]).toEqual([false, false, true]);
      expect((await effective()).threads_light_card).toBe(true);
    });

    it('keeps an unknown stored boolean, and a test run reads its own choice over the stored one', async () => {
      await request(app()).put('/api/config').send({ experimental: { future_flag: true, leader_status_follows_workers: false } }).expect(200);
      expect((await effective()).future_flag).toBe(true);
      await request(app('test-a')).put('/api/config').send({ experimental: { leader_status_follows_workers: true } }).expect(200);
      expect((await effective('test-a')).leader_status_follows_workers).toBe(true);
      expect((await effective()).leader_status_follows_workers).toBe(false);
      expect((await stored())?.leader_status_follows_workers).toBe(false);
    });
  });

  describe('experimental_on, when an experiment came on (core/org/holding-ack-switch.ts)', () => {
    const PAST = '2026-12-08T05:00:00.000Z';
    const stored = async () => (await request(app()).get('/api/config')).body.config.experimental_on;
    it('takes a past ISO time, and null removes it', async () => {
      await request(app()).put('/api/config').send({ experimental_on: { threads_holding_ack: PAST } }).expect(200);
      expect(await stored()).toEqual({ threads_holding_ack: PAST });
      await request(app()).put('/api/config').send({ experimental_on: { threads_holding_ack: null } }).expect(200);
      expect((await stored())?.threads_holding_ack).toBeUndefined();
    });
    it.each([123, 'not a time', new Date(Date.now() + 10 * 60_000).toISOString(), true])('refuses %j with a 400 naming the key, and keeps what was stored', async (bad) => {
      await request(app()).put('/api/config').send({ experimental_on: { threads_holding_ack: PAST } }).expect(200);
      const res = await request(app()).put('/api/config').send({ user: { name: 'Ada' }, experimental_on: { threads_holding_ack: bad } }).expect(400);
      expect(res.body.error).toContain('experimental_on.threads_holding_ack');
      expect(res.body.error).toContain('not in the future');
      const c = (await request(app()).get('/api/config')).body.config;
      expect(c.experimental_on).toEqual({ threads_holding_ack: PAST });
      expect(c.user?.name).not.toBe('Ada');
    });
    it('refuses a map that is not one', async () => {
      for (const bad of ['2026-12-08T05:00:00Z', [PAST]]) await request(app()).put('/api/config').send({ experimental_on: bad }).expect(400);
      await expect(fs.stat(CONFIG_FILE)).rejects.toThrow();
    });
  });
});
