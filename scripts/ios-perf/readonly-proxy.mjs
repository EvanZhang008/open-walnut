#!/usr/bin/env bun
/**
 * A read-only door to a REAL Walnut server, so the iOS app in a simulator can be measured on its
 * owner's own tasks and threads without being able to change one of them.
 *
 *   bun scripts/ios-perf/readonly-proxy.mjs [--port 34570] [--upstream http://127.0.0.1:3456]
 *                                            [--token-file <path>] [--stats <file>] [--delay-ms 40]
 *
 * - GET and HEAD (event streams too) go to the upstream; every other method is answered 403 here
 *   and never leaves this process. That is the guarantee: no build of the app, however old, can
 *   acknowledge, reply, send or mark read through it.
 * - Every request carries `x-walnut-test-run`, so the server keeps it out of its owner's
 *   presence, visits and view memory (src/core/test-run.ts).
 * - The app pairs with any made-up token; the real one, if the upstream needs one, is read from
 *   --token-file and stays in this process.
 * - `GET /__stats` answers what was asked for, by route: a request storm shows there. A request
 *   to it with `x-reset: 1` starts the counts over.
 *
 * - `--delay-ms` holds each answer back that long, as a phone's network does: loopback answers in
 *   a millisecond, and work that waits on answers one by one is over before anyone scrolls.
 *
 * Loopback only. The counts are all it writes to disk (--stats).
 */
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { pathToFileURL } from 'node:url';

/** A path as its route: ids out, so a thousand reads of one kind are one line. */
export function route(url) {
  return url
    .replace(/\?.*$/, '')
    .replace(/[0-9a-fA-F]{8}-[0-9a-fA-F-]{27}/g, ':id')
    .replace(/\b(th|tm|lt)-[0-9a-f]+/g, ':$1')
    .replace(/\/m[a-z0-9]{7}-[0-9a-f]{4}/g, '/:task');
}

/** The proxy's server, not listening yet. */
export function readOnlyProxy({ upstream, token = '', delayMs = 0 }) {
  const target = new URL(upstream);
  const client = target.protocol === 'https:' ? https : http;
  const asked = new Map();
  const blocked = new Map();
  const count = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  const byCount = (map) => Object.fromEntries([...map].sort((a, b) => b[1] - a[1]));
  const stats = () => ({ asked: byCount(asked), blocked: byCount(blocked) });

  const server = http.createServer((req, res) => {
    const json = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body, null, 2));
    };
    if (req.url === '/__stats') {
      json(200, stats());
      if (req.headers['x-reset']) { asked.clear(); blocked.clear(); }
      return;
    }
    const key = `${req.method} ${route(req.url)}`;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      count(blocked, key);
      req.resume();
      json(403, { error: { code: 'read_only', message: 'This test connection only reads.' } });
      return;
    }
    count(asked, key);
    const headers = { ...req.headers, host: target.host, 'x-walnut-test-run': 'ios-real-scroll' };
    delete headers.authorization;
    delete headers.cookie;
    if (token) headers.authorization = `Bearer ${token}`;
    const up = client.request(
      { protocol: target.protocol, hostname: target.hostname, port: target.port, method: req.method, path: req.url, headers },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.on('error', () => res.destroy());
        answer.pipe(res);
      },
    );
    up.on('error', (e) => (res.headersSent ? res.destroy() : json(502, { error: { code: 'upstream', message: e.message } })));
    res.on('close', () => up.destroy());
    setTimeout(() => up.end(), delayMs);
  });
  return { server, stats };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : fallback;
  };
  const port = Number(arg('port', '34570'));
  const upstream = arg('upstream', 'http://127.0.0.1:3456');
  const tokenFile = arg('token-file', '');
  const statsFile = arg('stats', '');
  const { server, stats } = readOnlyProxy({ upstream, token: tokenFile ? fs.readFileSync(tokenFile, 'utf8').trim() : '', delayMs: Number(arg('delay-ms', '0')) });
  server.listen(port, '127.0.0.1', () => console.log(`read-only door on http://127.0.0.1:${port} to ${upstream}`));
  if (statsFile) setInterval(() => fs.writeFile(statsFile, JSON.stringify(stats(), null, 2), () => {}), 5000).unref();
}
