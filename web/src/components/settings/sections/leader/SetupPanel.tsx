/**
 * "Keep a standby copy on <host>": the setup under a host's row (Settings > Remote Hosts), opened by the row menu's
 * "Keep a standby copy here..." or by Set up... in the host's Details (This host). Before a save it is the form
 * (SetupForm.tsx); after, the setup's steps and the first copy (SetupProgress.tsx). Close only closes the panel: a save
 * is not undone here.
 */
import { useEffect, useRef, type KeyboardEvent } from 'react';
import { focusLanded } from '@/utils/focus-landed';
import { SettingsButton } from '../../inputs/SettingsButton';
import { useLeaderHosts } from './LeaderHostsContext';
import { SetupForm } from './SetupForm';
import { SetupProgress } from './SetupProgress';

export function SetupPanel({ host, name, onClosed }: { host: string; name: string; /** After Close or Escape: the focus back on the row's More. */ onClosed?: () => void }) {
  const ctx = useLeaderHosts();
  const head = useRef<HTMLSpanElement>(null);
  useEffect(() => { requestAnimationFrame(() => focusLanded(head.current)); }, []);
  if (!ctx?.facts?.setup) return null;
  const { facts, names, openSetup, refresh } = ctx;
  const v = facts.setup!;
  const close = () => { openSetup(null); onClosed?.(); };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.preventDefault();
    close();
  };
  const mine = v.record?.host === host;
  return (
    <div className="rh-details rh-leader-panel" data-testid="rh-setup-panel" data-host={host} role="region" aria-label={`Keep a standby copy on ${name}`} onKeyDown={onKeyDown}>
      <div className="rh-details-head" data-fit-header="">
        <span ref={head} tabIndex={-1} className="rh-details-name wn-title" data-fit-title="">Keep a standby copy on {name}</span>
        <SettingsButton onClick={close} data-testid="rh-setup-close" aria-label={`Close keeping a standby copy on ${name}`}>Close</SettingsButton>
      </div>
      {mine ? <SetupProgress host={host} name={name} />
        : v.places ? <SetupForm host={host} name={name} places={v.places} names={names} onSaved={() => void refresh()} />
        : <p className="rh-leader-note" data-testid="rh-setup-none" role="status">A standby copy or the leader switch is set up already, so a setup does not start here.</p>}
    </div>
  );
}
