/** What the watch pass reads on the running server (sources.ts WatchReads). */
import { WALNUT_HOME } from '../../constants.js';
import { sleptBetween } from '../../lib/sleep-ledger.js';
import type { CronJob } from '../cron/types.js';
import type { Task } from '../types.js';
import { checkLinkUp, offPods, primaryMainTaskId } from '../routines/check-stalls.js';
import { hostAwayClock, hostsSettled } from '../routines/host-away.js';
import { blindMetricsNow } from './blind-metrics.js';
import { loopFaults } from './loops.js';
import type { MailWaiting, WatchReads } from './sources.js';

export function liveWatchReads(): WatchReads {
  // One pass reads each store once.
  let jobs: Promise<CronJob[]> | null = null;
  let tasks: Promise<Task[]> | null = null;
  let main: Promise<string | undefined> | null = null;
  const listed = (): Promise<Task[]> => (tasks ??= import('../task-manager.js').then((m) => m.listTasks()));
  return {
    jobs: () => (jobs ??= (async () => {
      const service = (await import('../../web/routes/cron.js')).getCronService();
      return service ? service.list({ includeDisabled: true }) : [];
    })()),
    tasks: listed,
    mainTaskId: () => (main ??= primaryMainTaskId()),
    linkUp: checkLinkUp,
    offPods,
    awayClock: hostAwayClock,
    settled: hostsSettled,
    slept: sleptBetween,
    letters: async () => {
      const { readLetterIndexForReplica } = await import('../human-inbox/store.js');
      return readLetterIndexForReplica({ readErrors: 'throw' });
    },
    sameHost: async (hosts) => {
      const [{ getConfig }, { credentialHost }] = await Promise.all([import('../config-manager.js'), import('../hosts/credential-host.js')]);
      const config = await getConfig();
      const known = new Map(await Promise.all(hosts.map(async (h) => [h, (await credentialHost(h, config)).host] as const)));
      return (a, b) => (known.get(a) ?? a) === (known.get(b) ?? b);
    },
    lateWaits: async (now) => (await import('../task-wait-until.js')).unwokenWaits(await listed(), now),
    lateReminders: async (now) => (await import('../boards/board-reminders.js')).undeliveredReminders(now),
    loops: (now) => loopFaults(now),
    blindMetrics: blindMetricsNow,
    mail: mailWaiting,
  };
}

async function mailWaiting(): Promise<MailWaiting[]> {
  const [{ readRouterAreas, accountBinding, activeRouter }, { mailIntakeQueue }, { readReconcileReport, reconcileKinds }, { routerReadiness }] = await Promise.all([
    import('../router/areas.js'), import('../../integrations/mail/intake-pending.js'), import('../router/reconcile.js'), import('../router/wake.js'),
  ]);
  const [areas, pending] = await Promise.all([readRouterAreas(WALNUT_HOME), mailIntakeQueue(WALNUT_HOME).read()]);
  // A router someone paused, or an org switched off, hands nothing on by design.
  const working = new Set<string>();
  for (const area of areas.areas) {
    const router = activeRouter(areas, area.id);
    if (router && (await routerReadiness(area.id, router.taskId)).ready) working.add(area.id);
  }
  const out = new Map<string, MailWaiting>();
  const at = (areaId: string): MailWaiting => {
    let row = out.get(areaId);
    if (!row) out.set(areaId, row = { areaId, waiting: 0, ...(activeRouter(areas, areaId) ? { taskId: activeRouter(areas, areaId)!.taskId } : {}) });
    return row;
  };
  for (const e of pending.entries) {
    // A mailbox no router reads has a letter of its own to the user (mail/router-intake.ts notices).
    const bound = accountBinding(areas, 'mail', e.account);
    if (!bound || !working.has(bound.areaId)) continue;
    const row = at(bound.areaId);
    row.waiting++;
    row.oldestMs = Math.min(row.oldestMs ?? e.at, e.at);
  }
  for (const area of areas.areas) {
    if (!working.has(area.id)) continue;
    const report = await readReconcileReport(area.id);
    // Only the kinds the check still looks at: one switched off leaves its last report behind.
    const kinds = await reconcileKinds(areas, area.id);
    const looked = (report?.accounts ?? []).filter((a) => kinds.has(a.kind));
    if (!report || !looked.length) continue;
    const row = at(area.id);
    row.checkedMs = report.at;
    const bad = looked.find((a) => a.error);
    if (bad) row.error = `${bad.kind}: ${bad.error}`;
  }
  return [...out.values()];
}
