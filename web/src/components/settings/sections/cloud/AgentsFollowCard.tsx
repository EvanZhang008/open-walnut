/**
 * "Agent move progress": after a switch of the leader machine, how each VP and lead moves here from the old machine
 * (src/core/org/agents-follow.ts). ONE settings row at the top of Phones & Cloud, under "Your Walnut runs on": the
 * summary, at its right one status in the worst tone there is, then Details, which opens every agent in the Settings
 * detail dialog (AgentsFollowDialog.tsx). The words are agents-follow-model.ts's.
 *
 * It reads GET /api/leader/agents-follow every 5 seconds until the move is done. A read that fails keeps the last one,
 * marked as not live; five minutes of them are said to Walnut Health once, never a popup. No card with the experiment
 * switchable_leader off, on a server without the route, without a switch that made this machine the leader, or when
 * the old machine had no VP or lead to move.
 */
import { useEffect, useMemo, useState } from 'react';
import { ApiError } from '@/api/client';
import { fetchAgentsFollow, reportAgentsFollowUnread, type AgentsFollowAnswer, type CurrentSwitch } from '@/api/agents-follow';
import { NoticeStatus } from '@/components/common/NoticeCard';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { useYieldsToTaskOpen } from '@/hooks/useOpenTask';
import { useAllHostStatus } from '@/hooks/useHostStatus';
import { hostDisplayLabel, localHostLabel } from '@/utils/host-display-label';
import { useServerPlatform } from '@/hooks/useHostDisplayLabel';
import { SettingsGroup, SettingsRow } from '../../SettingsSection';
import { SettingsButton } from '../../inputs/SettingsButton';
import { AgentsFollowDialog } from './AgentsFollowDialog';
import {
  cardOf, healthReportDue, hereName, NO_READS, POLL_MS, readAnswered, readFailed, readReported, readsGoOn, TITLE,
  type FollowReads, type Names,
} from './agents-follow-model';

/** The reads as the last pane left them: each tab of Phones & Cloud is its own pane, so a tab switch mounts it again. */
let kept: FollowReads = NO_READS;

function useFollowReads(on: boolean): FollowReads {
  const [reads, setReads] = useState(kept);
  useEffect(() => {
    if (!on) return;
    let r = kept;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        r = readAnswered(r, await fetchAgentsFollow(), Date.now());
      } catch (err) {
        r = readFailed(r, err instanceof ApiError && err.status === 404 ? 'absent' : 'no_answer', Date.now());
      }
      if (stopped) return;
      if (healthReportDue(r, Date.now()) && r.failing) {
        const said = await reportAgentsFollowUnread({ switchId: r.last?.current?.switchId ?? '', since: new Date(r.failing.since).toISOString(), why: r.failing.why })
          .then(() => true, () => false);
        // Not said (no answer to that either): the next failed read says it.
        if (said) r = readReported(r);
        if (stopped) return;
      }
      kept = r;
      setReads(r);
      if (readsGoOn(r)) timer = setTimeout(() => { void tick(); }, POLL_MS);
    };
    void tick();
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [on]);
  return reads;
}

type HostStatuses = ReturnType<typeof useAllHostStatus>;

/** Built outside the render, so the names' `host` closure keeps only what it reads (lean-callback-ratchet.test.ts). */
function namesOf(statuses: HostStatuses, here: AgentsFollowAnswer['here'], current: CurrentSwitch | null | undefined): Names {
  const me = hereName(here, current, localHostLabel());
  const host = (key: string) => (!key || key === '__local__' ? me : hostDisplayLabel(key, statuses.find((s) => s.host === key)?.label));
  return { here: me, old: host(current?.oldMachineHost ?? ''), host };
}

/** The machines by the names Settings gives them: this one as Settings names it, any other by its Remote Hosts label. */
function useNames(r: FollowReads): Names {
  const statuses = useAllHostStatus();
  const platform = useServerPlatform();
  const here = r.last?.here;
  const current = r.last?.current;
  // The platform is a dependency: this machine's name follows it when the server notes it (useServerPlatform).
  return useMemo(() => namesOf(statuses, here, current), [statuses, here, current, platform]);
}

export function AgentsFollowCard() {
  const on = useExperimental('switchable_leader');
  const reads = useFollowReads(on);
  const names = useNames(reads);
  const card = cardOf(reads, on, names);
  const [dialogOpen, setDialogOpen] = useState(false);
  const rows = card.shown ? card.rows : null;
  const listed = !!rows;
  // The card went (the experiment off, the record gone): its dialog goes with it.
  useEffect(() => { if (!listed) setDialogOpen(false); }, [listed]);
  // Open agent opens a task: the dialog yields to it (the task opens on Home), the focus goes with the task.
  const yieldToTask = useLeanCallback(() => setDialogOpen(false), []);
  useYieldsToTaskOpen(yieldToTask, dialogOpen);
  if (!card.shown) return null;
  const close = () => {
    setDialogOpen(false);
    // The Details key takes the focus back, as a row whose dialog closes does (VoiceAccuracyTakes).
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-af-details]')?.focus({ preventScroll: true }));
  };
  return (
    <>
      <SettingsGroup data-testid="agents-follow">
        <SettingsRow
          label={TITLE}
          help={card.summary}
          data-testid="agents-follow-row"
          control={(card.status || rows) && (
            <>
              {card.status && <NoticeStatus tone={card.status.tone} whole className="settings-tag settings-state">{card.status.word}</NoticeStatus>}
              {rows && <SettingsButton data-af-details="" onClick={() => setDialogOpen(true)} data-testid="agents-follow-details">Details</SettingsButton>}
            </>
          )}
        />
      </SettingsGroup>
      {dialogOpen && rows && <AgentsFollowDialog summary={card.summary} rows={rows} onClose={close} />}
    </>
  );
}
