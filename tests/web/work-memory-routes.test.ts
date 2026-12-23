/** A request's growth is named by its route, and no route of the server can answer outside the meter. */
import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { meterRequests, runRequest } from '../../src/web/middleware/work-memory-routes.js';
import { recentWork, startWorkMeter } from '../../src/core/observability/work-memory.js';

const MB = 1048576;
const SRC = path.resolve(__dirname, '../../src');
let stop: (() => void) | null = null;
let server: Server | null = null;
afterEach(async () => { stop?.(); stop = null; await new Promise<void>((r) => { if (server) { server.closeAllConnections?.(); server.close(() => r()); } else r(); }); server = null; });

describe('requests on the memory meter', () => {
  it('names each by its template, own growth in the handler and in its JSON, and lets a feed rest', async () => {
    let ms = 0; let bytes = 0;
    stop = startWorkMeter({ mono: () => ms, cpuUs: () => ms * 1000, bytes: () => bytes });
    const burn = (mb: number): void => { ms += 10; bytes += mb * MB; };
    const app = express();
    app.use(meterRequests);
    app.use(express.json());
    app.use('/api', (req, _res, next) => runRequest(req, next));
    const router = express.Router();
    router.post('/:id/grow', (_req, res) => { burn(40); res.json({ toJSON() { burn(20); return {}; } }); });
    router.get('/feed', (_req, res) => { res.setHeader('content-type', 'text/event-stream'); res.flushHeaders(); res.write(': hi\n\n'); });
    app.use('/api/things', router);
    server = await new Promise<Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/things`;
    const feed = await fetch(`${base}/feed`);
    const r = await fetch(`${base}/thing-12345678/grow`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    await r.text();
    burn(5); // under no label: the feed is open, and at rest
    const seen = recentWork();
    const row = seen.rows.find((x) => x.label === 'POST /api/things/:id/grow');
    expect(row && Math.round(row.ownMb)).toBe(60);
    expect(seen.rows.find((x) => x.label.includes('feed'))?.mixedMb ?? 0).toBe(0);
    expect(Math.round(seen.unnamedMb)).toBe(5);
    await feed.body?.cancel();
  });

  it('is the first thing on the Express app of the server, and no other app appears unseen', () => {
    const made = fs.readdirSync(SRC, { recursive: true }).map(String).filter((f) => f.endsWith('.ts'))
      .filter((f) => /=\s*express\(\)/.test(fs.readFileSync(path.join(SRC, f), 'utf8'))).map((f) => f.replaceAll('\\', '/'));
    // The doors a host's own server keeps for its leader and its plugins' backends: one router each, no API.
    expect(made.sort()).toEqual(['host-server/main.ts', 'replica/backend-door.ts', 'replica/leader-door.ts', 'web/server.ts']);
    const s = fs.readFileSync(path.join(SRC, 'web/server.ts'), 'utf8');
    expect(s.match(/\bapp\.(?:use|get|post|put|patch|delete|all)\([^\n]*/)?.[0]).toBe('app.use(meterRequests)');
  });
});
