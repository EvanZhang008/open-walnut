/**
 * One host row's part of the main Walnut (Settings > Remote Hosts; HostRow.tsx asks for it): its tag ("Your main
 * Walnut", "Standby copy"), the words after its state ("standby copy 12 s behind"), its menu's first item ("Move
 * main Walnut here...", disabled with its reason where it cannot; "Keep a standby copy here..." before any setup), and the
 * readiness check or the setup open under it. Nothing
 * outside Remote Hosts, before the page's first read, or with the experiment off: the row stays as it is.
 */
import type { ReactNode } from 'react';
import { SettingsTag } from '../../SettingsSection';
import type { RowMenuItem } from '../HostRow';
import { rowBits } from './leader-hosts-model';
import { useLeaderHosts } from './LeaderHostsContext';
import { holdsStandby, rowLocks, type RowLocks } from './row-locks';
import { ReadinessPanel } from './ReadinessPanel';
import { SetupPanel } from './SetupPanel';
import { SwitchPanel } from './SwitchPanel';
import { SwitchedPanel } from './SwitchedPanel';
import { switchedShown } from './switch-plan-model';
import { switchEnded, switchShown, switchView } from './switch-model';

export interface LeaderRowParts {
  tag: ReactNode;
  state: string | null;
  menu: RowMenuItem[];
  panel: ReactNode;
  /** The row's own keys a running switch or the standby copy holds, with why (row-locks.ts), or null. */
  locks: RowLocks | null;
  /** The row holds the standby copy: its Remove reads back first (StandbyRemoveConfirm.tsx). */
  standbyRemove: boolean;
}

const NONE: LeaderRowParts = { tag: null, state: null, menu: [], panel: null, locks: null, standbyRemove: false };

export function useLeaderRow(row: { alias?: string; local: boolean; name: string } | null, backToMore?: () => void): LeaderRowParts {
  const ctx = useLeaderHosts();
  if (!ctx?.facts || !row || (!row.local && !row.alias)) return NONE;
  const alias = row.alias ?? '';
  const bits = rowBits(ctx.facts, { alias, local: row.local }, ctx.names);
  if (!bits) return NONE;
  const tag = bits.tag === 'main'
    ? <SettingsTag tone="accent" title="The leader: it keeps your tasks and runs the CEO">Your main Walnut</SettingsTag>
    : bits.tag === 'standby'
      ? <SettingsTag title="It keeps a copy of your Walnut, ready to take over">Standby copy</SettingsTag>
      : null;
  // A switch to this row: its view under the row while it runs; once it ended, until closed or a check is opened.
  const sv = switchView(ctx.facts, ctx.names, { failedSince: ctx.failedSince, now: ctx.now ?? undefined });
  const mine = !!sv && sv.host === alias;
  const live = !!sv && !switchEnded(sv);
  const item = bits.item && live && bits.item.key === 'leader-move'
    ? { ...bits.item, disabled: true, why: `A switch to ${sv!.target} is under way: its steps are under its row.` }
    : bits.item;
  const menu: RowMenuItem[] = item ? [{
    key: item.key,
    label: item.label,
    disabled: item.disabled,
    ...(item.why ? { title: item.why } : {}),
    onSelect: () => {
      if (item.disabled) return;
      if (item.key === 'leader-setup') { ctx.openSetup(alias); return; }
      if (item.key !== 'leader-move') return;
      if (sv) ctx.dismissSwitch(ctx.facts?.switch?.id ?? null);
      ctx.setOpen(alias);
      void ctx.check(alias);
    },
  }] : [];
  const shown = mine && (live || (ctx.open !== alias && switchShown(sv!, ctx.facts.switch?.id, ctx.dismissedSwitch)));
  // After a switch to this machine: its result under the main Walnut's row (the local one), until closed.
  const panel = row.local ? (bits.tag === 'main' && switchedShown(ctx.facts, ctx.closedSwitched) ? <SwitchedPanel switched={ctx.facts.switched} onClosed={backToMore} /> : null)
    : shown ? <SwitchPanel view={sv!} name={row.name} onClosed={backToMore} />
    : ctx.open === alias ? <ReadinessPanel host={alias} name={row.name} onClosed={backToMore} />
    : ctx.setupOpen === alias ? <SetupPanel host={alias} name={row.name} onClosed={backToMore} />
    : null;
  return { tag, state: bits.state, menu, panel, locks: row.local ? null : rowLocks(ctx.facts, alias, ctx.names), standbyRemove: !row.local && holdsStandby(ctx.facts, alias) };
}

/** The locks of host `alias` a running switch holds (row-locks.ts), outside its row (its Details); null outside the page. */
export function useLeaderHostLocks(alias: string): RowLocks | null {
  const ctx = useLeaderHosts();
  return ctx?.facts ? rowLocks(ctx.facts, alias, ctx.names) : null;
}
