/**
 * "Move your main Walnut to <host>": the readiness check under the host's row (Settings > Remote Hosts), opened by
 * its menu's "Move main Walnut here...". The check starts as it opens and changes nothing; each part is a row with
 * its state. While the way back is not there (the verdict one-way) the window offers no move: the line says why and
 * until when, and only Check again is there. On a ready verdict the server's gate decides (`switchOffer`: a check
 * of this host from the last 10 minutes, this Walnut holding the permission, no switch open): "Switch to <host>..."
 * opens the confirm (the downtime, the sessions, when a cancel still rolls it back), or the line says why not.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { startLeaderSwitch } from '@/api/leader-hosts';
import { useConfirm } from '@/hooks/useConfirm';
import { log } from '@/utils/log';
import { SettingsRow } from '../../SettingsSection';
import { SettingsButton } from '../../inputs/SettingsButton';
import { NoticeStatus } from '@/components/common/NoticeCard';
import { focusLanded } from '@/utils/focus-landed';
import { DetailsPart } from '../DetailsPart';
import { checkHead, readinessRowWords, sentence } from './leader-hosts-model';
import { useLeaderHosts } from './LeaderHostsContext';
import { switchConfirm } from './switch-plan-model';
import { startOffered } from './switch-model';

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function ReadinessPanel({ host, name, onClosed }: { host: string; name: string; /** After Close or Escape: the focus back on the row's More. */ onClosed?: () => void }) {
  const ctx = useLeaderHosts();
  const head = useRef<HTMLSpanElement>(null);
  const confirm = useConfirm();
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  useEffect(() => { requestAnimationFrame(() => focusLanded(head.current)); }, []);
  if (!ctx?.facts) return null;
  const { facts, names, setOpen, check, checkError, refresh } = ctx;
  const c = facts.check && facts.check.host === host ? facts.check : null;
  const running = !!c && !c.finishedAt;
  const top = checkHead(c, name, names);
  const machine = facts.hosts?.[host]?.machine;
  const close = () => { setOpen(null); onClosed?.(); };
  // The server's gate for a start from here (absent from an older server: the command line, as before).
  const offer = facts.switchOffer && facts.switchOffer.host === host ? facts.switchOffer : null;
  const ready = c?.verdict === 'ready' && !running;
  const canStart = startOffered(facts, host);
  const start = async () => {
    if (!c || starting) return;
    const w = switchConfirm(facts, c, name, names);
    const ok = await confirm({
      title: w.title,
      message: (
        <div className="rh-switch-confirm" data-testid="rh-switch-confirm">
          {w.rows.map((r) => <p key={r.key} data-testid={`rh-switch-confirm-${r.key}`}><strong>{r.label}</strong> {r.text}</p>)}
        </div>
      ),
      confirmLabel: w.confirmLabel,
      cancelLabel: 'Not now',
    });
    if (!ok) return;
    setStarting(true);
    setStartError(null);
    try {
      await startLeaderSwitch(host);
      // The switch's own view takes this panel's place under the row.
      setOpen(null);
      await refresh();
    } catch (err) {
      log.debug('leader-switch', 'start from the window refused', { host, error: messageOf(err) });
      setStartError(messageOf(err));
    } finally {
      setStarting(false);
    }
  };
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
                <span className="settings-addons-inline">
                  <SettingsButton disabled={running || starting} reserve={['Check again', 'Checking...']} data-testid="rh-leader-check" onClick={again}>
                    {running ? 'Checking...' : 'Check again'}
                  </SettingsButton>
                  {canStart && (
                    <SettingsButton variant="primary" busy={starting} busyLabel="Starting..." reserve={[`Switch to ${name}...`, 'Starting...']} data-testid="rh-leader-switch" onClick={() => void start()}>
                      Switch to {name}...
                    </SettingsButton>
                  )}
                </span>
              }
            >
              {ready && facts.canAct === false && (
                <span className="rh-leader-note" data-testid="rh-leader-elsewhere">To move it, open Remote Hosts in Walnut on {names.localWords}.</span>
              )}
              {ready && facts.canAct !== false && offer?.refusal && (
                <span className="rh-leader-note" data-testid="rh-leader-offer-refused">{sentence(offer.refusal.why)}</span>
              )}
              {ready && facts.canAct !== false && facts.switchOffer === undefined && machine && (
                <span className="rh-leader-note" data-testid="rh-leader-cli">Moving from this window comes later; on {names.localWords}, <code>walnut leader switch --to {machine}</code> moves it now.</span>
              )}
              {startError && <span className="rh-leader-note" role="status" data-testid="rh-leader-switch-error">{startError}</span>}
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
