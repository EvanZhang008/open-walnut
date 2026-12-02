/**
 * "Move your main Walnut to <host>": the readiness check under the host's row (Settings > Remote Hosts), opened by
 * its menu's "Move main Walnut here...". The check starts as it opens and changes nothing; each part is a row with
 * its state. While the way back is not there (the verdict one-way) the window offers no move: the line says why and
 * until when, and only Check again is there.
 */
import { useEffect, useRef, type KeyboardEvent } from 'react';
import { SettingsRow } from '../../SettingsSection';
import { SettingsButton } from '../../inputs/SettingsButton';
import { NoticeStatus } from '@/components/common/NoticeCard';
import { focusLanded } from '@/utils/focus-landed';
import { DetailsPart } from '../DetailsPart';
import { checkHead, readinessRowWords } from './leader-hosts-model';
import { useLeaderHosts } from './LeaderHostsContext';

export function ReadinessPanel({ host, name, onClosed }: { host: string; name: string; /** After Close or Escape: the focus back on the row's More. */ onClosed?: () => void }) {
  const ctx = useLeaderHosts();
  const head = useRef<HTMLSpanElement>(null);
  useEffect(() => { requestAnimationFrame(() => focusLanded(head.current)); }, []);
  if (!ctx?.facts) return null;
  const { facts, names, setOpen, check, checkError } = ctx;
  const c = facts.check && facts.check.host === host ? facts.check : null;
  const running = !!c && !c.finishedAt;
  const top = checkHead(c, name, names);
  const machine = facts.hosts?.[host]?.machine;
  const close = () => { setOpen(null); onClosed?.(); };
  // Check again turns busy under the focus: the focus goes to the panel's head, so Escape still closes it.
  const again = () => { void check(host); requestAnimationFrame(() => focusLanded(head.current)); };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.preventDefault();
    close();
  };
  return (
    <div className="rh-details rh-leader-panel" data-testid="rh-leader-panel" data-host={host} role="region" aria-label={`Move your main Walnut to ${name}`} onKeyDown={onKeyDown}>
      <div className="rh-details-head" data-fit-header="">
        <span ref={head} tabIndex={-1} className="rh-details-name wn-title" data-fit-title="">Move your main Walnut to {name}</span>
        <SettingsButton onClick={close} data-testid="rh-leader-close" aria-label={`Close moving your main Walnut to ${name}`}>Close</SettingsButton>
      </div>
      <DetailsPart id="readiness" title="Readiness check" defaultOpen>
        {() => (
          <div className="rh-leader-rows" data-testid="rh-leader-rows" aria-busy={running}>
            <SettingsRow
              label={`Move to ${name}`}
              help={<span className="rh-leader-head" data-tone={top.tone} data-testid="rh-leader-head" role="status">{checkError ?? top.text}</span>}
              control={
                <SettingsButton disabled={running} reserve={['Check again', 'Checking...']} data-testid="rh-leader-check" onClick={again}>
                  {running ? 'Checking...' : 'Check again'}
                </SettingsButton>
              }
            >
              {c?.verdict === 'ready' && machine && (
                <span className="rh-leader-note" data-testid="rh-leader-cli">Moving from this window comes later; on {names.localWords}, <code>walnut leader switch --to {machine}</code> moves it now.</span>
              )}
            </SettingsRow>
            {c?.rows.map((r) => {
              const w = readinessRowWords(r, name, names);
              return (
                <SettingsRow
                  key={r.key}
                  data-testid={`rh-leader-row-${r.key}`}
                  data-check-state={r.state}
                  label={w.title}
                  help={<span className="rh-leader-line">{w.line}</span>}
                  control={<NoticeStatus tone={w.tone} whole>{w.word}</NoticeStatus>}
                >
                  {w.detail && <span className="rh-leader-detail">{w.detail}</span>}
                </SettingsRow>
              );
            })}
          </div>
        )}
      </DetailsPart>
    </div>
  );
}
