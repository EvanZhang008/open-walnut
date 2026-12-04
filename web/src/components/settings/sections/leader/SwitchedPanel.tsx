/**
 * "Switched to <machine> at <time>": the result of the switch that made this machine the main Walnut, under its row
 * (the design's section 7), until closed or for a day: what moved, what stayed on its host, what is to confirm and what
 * needs attention, from the server's facts (core/leader/switch/switch-plan.ts `switched`; words in switch-plan-model.ts).
 * Close only hides it: nothing is changed. It appears by itself (no press opened it), so it never takes the focus.
 */
import { Link } from 'react-router-dom';
import { NoticeStatus } from '@/components/common/NoticeCard';
import { SettingsRow } from '../../SettingsSection';
import { SettingsButton } from '../../inputs/SettingsButton';
import { DetailsPart } from '../DetailsPart';
import { useLeaderHosts } from './LeaderHostsContext';
import { switchedRows, switchedTitle } from './switch-plan-model';
import type { SwitchedFacts } from '@/api/leader-hosts';

export function SwitchedPanel({ switched, onClosed }: { switched: SwitchedFacts; /** After Close: the focus back on the row's More. */ onClosed?: () => void }) {
  const ctx = useLeaderHosts();
  if (!ctx) return null;
  const { names } = ctx;
  const title = switchedTitle(switched, names);
  const rows = switchedRows(switched, names);
  // Agent move progress (Phones & Cloud) beside what needs attention, else beside what moved.
  const linkOn = switched.agents?.of ? (rows.some((r) => r.key === 'attention') ? 'attention' : 'moves') : null;
  return (
    <div className="rh-details rh-leader-panel" data-testid="rh-switched-panel" role="region" aria-label={title}>
      <div className="rh-details-head" data-fit-header="">
        <span className="rh-details-name wn-title" data-fit-title="" data-testid="rh-switched-title">{title}</span>
        <SettingsButton onClick={() => { ctx.closeSwitched(switched.id); onClosed?.(); }} data-testid="rh-switched-close" aria-label={`Close ${title}`}>Close</SettingsButton>
      </div>
      <DetailsPart id="switched" title="What moved" defaultOpen>
        {() => (
          <div className="rh-leader-rows" data-testid="rh-switched-rows">
            {rows.map((r) => (
              <SettingsRow
                key={r.key}
                data-testid={`rh-switched-${r.key}`}
                label={r.label}
                help={
                  <>
                    {r.text}
                    {r.key === linkOn && <> <Link className="settings-addons-link" to="/settings#cloud" data-testid="rh-switched-agents">Agent move progress</Link></>}
                  </>
                }
                control={r.word ? <NoticeStatus tone={r.word.tone} whole>{r.word.text}</NoticeStatus> : undefined}
              />
            ))}
          </div>
        )}
      </DetailsPart>
    </div>
  );
}
