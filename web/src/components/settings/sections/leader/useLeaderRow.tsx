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
import { ReadinessPanel } from './ReadinessPanel';
import { SetupPanel } from './SetupPanel';

export interface LeaderRowParts {
  tag: ReactNode;
  state: string | null;
  menu: RowMenuItem[];
  panel: ReactNode;
}

const NONE: LeaderRowParts = { tag: null, state: null, menu: [], panel: null };

export function useLeaderRow(row: { alias?: string; local: boolean; name: string } | null, backToMore?: () => void): LeaderRowParts {
  const ctx = useLeaderHosts();
  if (!ctx?.facts || !row || (!row.local && !row.alias)) return NONE;
  const alias = row.alias ?? '';
  const bits = rowBits(ctx.facts, { alias, local: row.local }, ctx.names);
  if (!bits) return NONE;
  const tag = bits.tag === 'main'
    ? <SettingsTag tone="accent" title="The leader: it keeps your tasks and runs Main">Your main Walnut</SettingsTag>
    : bits.tag === 'standby'
      ? <SettingsTag title="It keeps a copy of your Walnut, ready to take over">Standby copy</SettingsTag>
      : null;
  const item = bits.item;
  const menu: RowMenuItem[] = item ? [{
    key: item.key,
    label: item.label,
    disabled: item.disabled,
    ...(item.why ? { title: item.why } : {}),
    onSelect: () => {
      if (item.disabled) return;
      if (item.key === 'leader-setup') { ctx.openSetup(alias); return; }
      if (item.key !== 'leader-move') return;
      ctx.setOpen(alias);
      void ctx.check(alias);
    },
  }] : [];
  const panel = row.local ? null
    : ctx.open === alias ? <ReadinessPanel host={alias} name={row.name} onClosed={backToMore} />
    : ctx.setupOpen === alias ? <SetupPanel host={alias} name={row.name} onClosed={backToMore} />
    : null;
  return { tag, state: bits.state, menu, panel };
}
