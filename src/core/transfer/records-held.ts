/**
 * Whether a move's archive of a conversation (`<move dir>/claude`, engine-records.ts) is only a copy: the raw
 * transcript `<sid>.jsonl` and its sidecar `<sid>/**` still sit whole in an engine's own folder on this machine
 * or a connected host. Names and sizes only; no conversation is read. A transcript only grows, so a file at
 * least as long under the same name is the original or its continuation.
 */
import path from 'node:path';
import { LOCAL_HOST } from './planner.js';

const TRANSCRIPT = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/;

/** The names in `dir` (`<sid>.jsonl`, `<sid>`) that another place holds whole. Pictures and task lists are never named: nothing here can tell. No host is asked after `askBy` (epoch ms). */
export async function carriedRecordsHeld(dir: string, askBy: number): Promise<Set<string>> {
  const fsp = await import('node:fs/promises');
  const held = new Set<string>();
  const names = await fsp.readdir(dir);
  const sids = names.map((n) => TRANSCRIPT.exec(n)?.[1]).filter((s): s is string => !!s);
  if (sids.length === 0) return held;
  const { listConnectedDaemonsByHost } = await import('../../providers/daemon-connection.js');
  const hosts = [...new Set([LOCAL_HOST, ...listConnectedDaemonsByHost().keys()])];
  for (const sid of sids) {
    const files = new Map([[`${sid}.jsonl`, (await fsp.stat(path.join(dir, `${sid}.jsonl`))).size]]);
    if (names.includes(sid)) {
      for (const e of await fsp.readdir(path.join(dir, sid), { recursive: true, withFileTypes: true })) {
        if (e.isDirectory()) continue;
        const p = path.join(e.parentPath, e.name);
        files.set(path.relative(dir, p), (await fsp.lstat(p)).size);
      }
    }
    for (const host of hosts) {
      if (Date.now() >= askBy) return held;
      if (!await holds(host, sid, files).catch(() => false)) continue;
      for (const n of [`${sid}.jsonl`, sid]) if (names.includes(n)) held.add(n);
      break;
    }
  }
  return held;
}

/** Every one of `files` (relative to the transcript's folder, with its size) is on `host`, at least as long. */
async function holds(host: string, sid: string, files: ReadonlyMap<string, number>): Promise<boolean> {
  const { findTranscript } = await import('./daemon-transfer-client.js');
  const found = await findTranscript(host, sid);
  if (found.kind !== 'one') return false;
  const { DaemonFileReader } = await import('../daemon-file-reader.js');
  const reader = new DaemonFileReader(host);
  const root = path.posix.dirname(found.path);
  const byDir = new Map<string, Array<[string, number]>>();
  for (const [rel, size] of files) {
    const at = path.posix.dirname(rel);
    byDir.set(at, [...(byDir.get(at) ?? []), [path.posix.basename(rel), size]]);
  }
  for (const [at, want] of byDir) {
    const there = new Map((await reader.listDirDetailed(path.posix.join(root, at))).map((e) => [e.name, e.size ?? -1]));
    if (!want.every(([name, size]) => (there.get(name) ?? -1) >= size)) return false;
  }
  return true;
}
