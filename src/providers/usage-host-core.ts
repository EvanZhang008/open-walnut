import fs from 'node:fs/promises';
import path from 'node:path';
import { scanCanonicalUsage, scanCostState } from './usage-scan-core.js';
import { scanCanonicalUsageIndexed, usageIndexPath, type DiskNotes } from './usage-scan-index.js';
import { scanProxyUsage, reconcileUsageAsync } from './usage-reconcile-core.js';
import { setImmediate } from 'node:timers/promises';
import { priceUsage } from '../core/usage/pricing.js';
import { claudeSessionMetas, outsideSessionIds, WALNUT_SESSION_ENTRYPOINTS, type ClaudeSessionMeta } from './claude-outside-core.js';

export interface UsageScanRequest {
  projectsDir: string;
  proxyLogDir?: string;
  since?: string;
  until: string;
  sessionIds?: string[];
  lifetime?: boolean;
  /** Where the host keeps its transcript file index (usage-scan-index.ts); unset: read every file. */
  indexDir?: string;
  /** Also read the sessions Walnut has no record of (claude-outside-v1), and say how each one was started. */
  outside?: boolean;
}

const NEAR_MS = 10 * 60_000;

/** `notes`: the disk-write ledger of the server this runs in; the scan's own files are named there. */
export async function scanHostUsage(request: UsageScanRequest, notes?: DiskNotes) {
  const since = request.since === undefined ? undefined : Date.parse(request.since);
  const until = Date.parse(request.until);
  if ((since !== undefined && !Number.isFinite(since)) || !Number.isFinite(until)
    || (since !== undefined && since > until)) throw new RangeError('Invalid usage collection window');
  const files: string[] = [];
  if (request.proxyLogDir) {
    try {
      for (const name of await fs.readdir(request.proxyLogDir)) {
        if (name === 'proxy.log' || /^proxy\.log\.\d{4}-\d{2}-\d{2}$/.test(name)) {
          // A log rotated three days before the window opens holds none of its requests
          // (by the date in its name: a copied file's mtime is not to be trusted).
          const rotated = name.slice('proxy.log.'.length);
          if (since !== undefined && rotated && Date.parse(`${rotated}T00:00:00Z`) < since - 3 * 86_400_000) continue;
          files.push(path.join(request.proxyLogDir, name));
        }
      }
    } catch { /* Missing evidence stays unverified. */ }
  }
  // Sessions Walnut did not start: their ids join the ones asked for (the proxy evidence too), and the page says how each began.
  const metas = request.outside ? await claudeSessionMetas(request.projectsDir, request.indexDir, notes) : undefined;
  // (No session list at all already reads every session.)
  const sessionIds = metas && request.sessionIds ? [...new Set([...request.sessionIds, ...outsideSessionIds(metas)])] : request.sessionIds;
  const upstream = await scanProxyUsage({ files, sessionIds });
  // Requests ten minutes or more outside the window cannot compete for one of its
  // responses; keeping them would stretch the transcript read back by days.
  if (since !== undefined && !request.lifetime) {
    upstream.records = upstream.records.filter(r => (r.finishedMs ?? r.startedMs) >= since - NEAR_MS && r.startedMs < until + NEAR_MS);
  }
  let retainedSince = since;
  let retainedUntil = since === until ? until + 1 : until;
  // Retain every competitor before clipping; proxy compatibility includes its right endpoint.
  for (const record of upstream.records) {
    if (retainedSince !== undefined) retainedSince = Math.min(retainedSince, record.startedMs - 5_000);
    retainedUntil = Math.max(retainedUntil, (record.finishedMs ?? record.startedMs) + 5_000 + 1);
  }
  const retainedEnd = new Date(retainedUntil);
  const window = { ...request,
    since: request.lifetime || retainedSince === undefined ? undefined : new Date(retainedSince),
    until: request.lifetime ? undefined : Number.isFinite(retainedEnd.getTime()) ? retainedEnd : undefined,
  };
  window.sessionIds = sessionIds;
  const indexed = request.indexDir && !request.lifetime
    ? await scanCanonicalUsageIndexed({ ...window, indexPath: usageIndexPath(request.indexDir, request.projectsDir), notes })
    : undefined;
  const scanned = indexed ?? await scanCanonicalUsage(window);
  // A transcript whose first lines could not be read is an unreadable file of this pass, so the server reads it in full again.
  const canonical = metas?.unreadable ? { ...scanned, diagnostics: { ...scanned.diagnostics, unreadable_files: scanned.diagnostics.unreadable_files + metas.unreadable } } : scanned;
  const scoped = await reconcileUsageAsync(canonical.records, upstream.records, request.lifetime ? {} : { since, until });
  const used = new Set<typeof upstream.records[number]>();
  for (const [index, record] of scoped.records.entries()) {
    if (record.upstream) used.add(record.upstream);
    if (index % 100 === 99) await setImmediate();
  }
  const inWindow: typeof upstream.records = [];
  for (const [index, record] of upstream.records.entries()) {
    if (request.lifetime || used.has(record) || ((since === undefined || record.startedMs >= since) && record.startedMs < until)) inWindow.push(record);
    if (index % 100 === 99) await setImmediate();
  }
  // How each session that is not a Walnut session (or was started outside one) began, kept for the pages to carry.
  let outsideMeta: Map<string, ClaudeSessionMeta> | undefined;
  if (metas) {
    outsideMeta = new Map();
    const asked = new Set(request.sessionIds ?? []);
    for (const [index, record] of scoped.records.entries()) {
      const meta = outsideMeta.has(record.sessionId) ? undefined : metas.get(record.sessionId);
      if (meta && (!asked.has(meta.sessionId) || !WALNUT_SESSION_ENTRYPOINTS.has(meta.entrypoint))) outsideMeta.set(meta.sessionId, meta);
      if (index % 1000 === 999) await setImmediate();
    }
  }
  return { canonical: { ...canonical, records: scoped.records }, upstream: { ...upstream, records: inWindow },
    reconciliation: scoped, until: request.until, ...(indexed ? { scan: indexed.scan } : {}), ...(outsideMeta ? { outsideMeta } : {}) };
}

export function createUsagePages() {
  const jobs = new Map<string, { result: Awaited<ReturnType<typeof scanHostUsage>>; expiresAt: number }>();
  function page(key: string, offset = 0) {
    for (const [key, job] of jobs) if (job.expiresAt < Date.now()) jobs.delete(key);
    if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError('Invalid usage page offset');
    const result = jobs.get(key)?.result;
    if (!result) throw new Error('Usage collection expired; check sources again.');
    const records = result.reconciliation.records.slice(offset, offset + 500);
    // The sessions whose records this page carries, and how each began (outside runs only; absent on a plain scan).
    const { outsideMeta, ...rest } = result as typeof result & { outsideMeta?: Map<string, ClaudeSessionMeta> };
    const outsideSessions = outsideMeta ? [...new Set(records.map(r => r.sessionId))].flatMap(id => outsideMeta.get(id) ?? []) : undefined;
    const end = offset + records.length;
    const done = end >= result.reconciliation.records.length;
    const evidence = { ...rest, ...(outsideSessions ? { outsideSessions } : {}), canonical: { ...result.canonical, records: [], costStates: [] }, upstream: { ...result.upstream, records: [],
      recordCount: result.upstream.records.length }, reconciliation: { ...result.reconciliation, records,
      upstreamUnmatched: [], unmatchedCount: result.reconciliation.upstreamUnmatched.length,
      responseCount: result.reconciliation.records.length,
      matchedCount: result.reconciliation.records.filter(r => r.verification === 'matched').length } };
    if (done) jobs.delete(key);
    return { result: evidence, key, offset: end, done };
  }
  function store(result: Awaited<ReturnType<typeof scanHostUsage>>): string {
    if (jobs.size >= 2) jobs.delete(jobs.keys().next().value!);
    const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    jobs.set(key, { result, expiresAt: Date.now() + 15 * 60_000 });
    setTimeout(() => jobs.delete(key), 15 * 60_000).unref();
    return key;
  }
  // A scan can run longer than a link to the host stays up (the first full read of a big host takes ten minutes). It goes on without
  // its requester, and the same request asked again within 15 minutes of its start (the time its pages are kept) takes up the same scan instead of starting over.
  const asked = new Map<string, Promise<string>>();
  async function scan(request: UsageScanRequest, run: () => Promise<Awaited<ReturnType<typeof scanHostUsage>>>) {
    const { until: _until, ...same } = request;
    const signature = JSON.stringify([same.since ?? null, same.proxyLogDir ?? null, same.outside === true, same.lifetime === true, same.sessionIds ?? null]);
    const held = asked.get(signature);
    if (held) {
      try { return page(await held); } catch { asked.delete(signature); /* its pages are gone or it failed: scan again */ }
    }
    const started = run().then(store);
    asked.set(signature, started);
    started.catch(() => { if (asked.get(signature) === started) asked.delete(signature); });
    setTimeout(() => { if (asked.get(signature) === started) asked.delete(signature); }, 15 * 60_000).unref();
    return page(await started);
  }
  return {
    put(result: Awaited<ReturnType<typeof scanHostUsage>>) { return page(store(result)); }, page, scan,
  };
}

export { scanCostState, priceUsage };
export { scanSessionCost, SESSION_COST_DAY_SPLIT } from './session-cost-core.js';
export { scanCodexOutside } from './codex-outside-core.js';
export { createUsageBudgetRuntime } from './usage-budget-runtime.js';
export { createBudgetControl } from './usage-budget-control.js';
