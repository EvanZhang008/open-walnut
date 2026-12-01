/**
 * A plugin's one "Runs on" row on its page (experiment `plugin_backend_on_host`; with it off the
 * page keeps the jobs' own row of today, PluginJobsControls): a group named Machine, whose row
 * names the machine (Automatic by default, "(automatic)" after the name while it is) and the one
 * line that says why, in the warning tone while it cannot run. The key opens the machine picker
 * (hosts/MachinePicker.tsx). Every word comes from the server (src/core/plugins/runs-on-view.ts);
 * a pick is the jobs' own write (PUT .../jobs/run-on, which also places the backend).
 *
 * Two answers of the server show here as the page's notices do (SettingsNotice), each one short line
 * by where the plugin stands now with its detail on request: a pick's receipt, and that of the one key
 * a hold offers ("Use this machine's sign-in": its sign-in changed on another machine, so it runs only
 * there until this machine's own sign-in is used again). A read that keeps failing keeps the row,
 * says so, and offers Try again.
 * A plugin with jobs adds where its jobs stand when that is not "running" (the jobs view's line).
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { SettingsGroup, SettingsNotice, SettingsRow } from '@/components/settings/SettingsSection';
import { SettingsButton } from '@/components/settings/inputs/SettingsButton';
import { MachinePicker } from '@/components/hosts/MachinePicker';
import { putRunsOn, signInHere, type RunsOnReceipt } from '@/api/plugin-runs-on';
import { refreshPluginRunsOn, usePluginRunsOnRead } from '@/hooks/usePluginRunsOn';
import { saveErrorMessage } from '@/components/settings/settings-pane-context';
import { installHoverTip } from '@/components/common/hover-tip';
import { clockTime } from '@/utils/time';

export function PluginRunsOnGroup({ pluginId, pluginName, jobsLine }: {
  pluginId: string;
  pluginName: string;
  /** Where its jobs stand, when it has jobs and they do not run as asked (PluginJobsControls). */
  jobsLine?: string | null;
}) {
  const { view, status, stale, readAt } = usePluginRunsOnRead(pluginId);
  const [busy, setBusy] = useState<'pick' | 'sign-in' | 'read' | 'retry' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<{ kind: 'info' | 'success'; words: string; more: string | null } | null>(null);
  const [details, setDetails] = useState(false);
  const [rowDetails, setRowDetails] = useState(false);
  const helpId = useId();
  const signInWhyId = useId();
  // The key of the hold says what it does the moment the pointer or the focus is on it (hover-tip.ts).
  useEffect(() => { if (view?.hold?.action || view?.retry) installHoverTip(); }, [view?.hold?.action, view?.retry]);
  // A receipt tells where the plugin stood when it was given: once the facts it read move (the machine
  // answers again, starts it, or goes away), it is old news and goes; the row says where it stands now.
  const factsNow = view?.facts ? JSON.stringify(view.facts) : '';
  const saidOn = useRef<string | null>(null);
  useEffect(() => {
    if (!said || busy) { saidOn.current = null; return; }
    if (saidOn.current === null) saidOn.current = factsNow;
    else if (saidOn.current !== factsNow) setSaid(null);
  }, [said, busy, factsNow]);
  if (!view && status !== 'failed') return null;

  const receive = (kind: 'info' | 'success', answer: RunsOnReceipt) => {
    if (answer.backend) setSaid({ kind, words: answer.backend, more: answer.backendMore ?? null });
  };
  const write = async (what: 'pick' | 'sign-in' | 'retry', run: () => Promise<RunsOnReceipt>, kind: 'info' | 'success') => {
    setBusy(what);
    setError(null);
    setSaid(null);
    setDetails(false);
    try {
      receive(kind, await run());
    } catch (err) {
      setError(saveErrorMessage(err));
    } finally {
      await refreshPluginRunsOn(pluginId);
      setBusy(null);
    }
  };
  const readAgain = async () => {
    setBusy('read');
    try { await refreshPluginRunsOn(pluginId); } finally { setBusy(null); }
  };

  // Every read so far failed: the row stays, says so and tries again (it is the way back to a machine).
  const failed = !view;
  const staleLine = stale && readAt ? ` Could not check just now; as of ${clockTime(readAt)}.` : '';
  const help = failed ? `Walnut could not read where ${pluginName} runs. It tries again.`
    : `${view.help.text}${jobsLine ? ` ${jobsLine}` : ''}${staleLine}`;
  const rowMore = !failed ? view.details : null;
  return (
    <SettingsGroup heading="Machine" className="apps-detail-group" data-testid={`plugin-machine-${pluginId}`}>
      <SettingsRow
        label="Runs on"
        help={(
          <>
            <span id={helpId} data-testid={`plugin-runs-on-help-${pluginId}`}>{linkedHelp(help, view?.helpLink)}</span>
            {rowMore && (
              <>
                {' '}
                {/* The shared inline link key: 44 px to touch on a phone (styles/buttons.css), the row's own words stay short. */}
                <SettingsButton variant="text" className="btn-link-inline plugin-runs-on-more-key" aria-expanded={rowDetails} data-testid={`plugin-runs-on-more-${pluginId}`} onClick={() => setRowDetails((d) => !d)}>
                  {rowDetails ? 'Hide details' : 'Details'}
                </SettingsButton>
                {rowDetails && <span className="plugin-runs-on-said-more" data-testid={`plugin-runs-on-details-${pluginId}`}>{rowMore}</span>}
              </>
            )}
          </>
        )}
        state={failed || view.help.tone === 'warning' ? 'warning' : undefined}
        error={error ?? undefined}
        data-testid={`plugin-runs-on-${pluginId}`}
        data-state-of={failed ? 'failed' : view.state}
        data-away={view?.away ? 'true' : undefined}
        data-hold={view?.hold ? 'true' : undefined}
        data-stale={stale ? 'true' : undefined}
        control={failed ? (
          <SettingsButton data-testid={`plugin-runs-on-retry-${pluginId}`} busy={busy === 'read'} busyLabel="Reading..." onClick={() => void readAgain()} aria-describedby={helpId}>
            Try again
          </SettingsButton>
        ) : (
          <>
            {view.hold?.action && (
              <SettingsButton
                data-testid={`plugin-runs-on-sign-in-${pluginId}`}
                data-hover-tip={view.hold.actionTitle}
                data-hover-tip-side="below"
                aria-describedby={signInWhyId}
                busy={busy === 'sign-in'}
                busyLabel="Working..."
                holdFocus
                onClick={() => void write('sign-in', () => signInHere(pluginId), 'success')}
              >
                {view.hold.action}
              </SettingsButton>
            )}
            {view.hold?.action && <span id={signInWhyId} hidden>{view.hold.actionTitle}</span>}
            {view.retry && (
              <SettingsButton
                data-testid={`plugin-runs-on-try-again-${pluginId}`}
                data-hover-tip={view.retry.offline ?? view.retry.title}
                data-hover-tip-side="below"
                busy={busy === 'retry'}
                busyLabel="Working..."
                holdFocus
                onClick={() => void write('retry', () => putRunsOn(pluginId, view.retry!.host), 'info')}
              >
                {view.retry.action}
              </SettingsButton>
            )}
            <MachinePicker
              label={view.button.label}
              heading="Runs on"
              ariaLabel="Runs on"
              options={view.options}
              note={view.menuNote}
              noteLink={view.menuLink ?? null}
              disabled={view.button.disabled}
              busy={busy === 'pick'}
              describedBy={helpId}
              testId={`plugin-runs-on-key-${pluginId}`}
              onPick={(key) => void write('pick', () => putRunsOn(pluginId, key), 'info')}
            />
          </>
        )}
      />
      {said && (
        // One short line by where it stands now; the rest opens on request. Announced as it lands.
        <SettingsNotice
          kind={said.kind}
          role="status"
          onClose={() => setSaid(null)}
          action={said.more ? (
            <SettingsButton variant="text" className="btn-link-inline" aria-expanded={details} data-testid={`plugin-runs-on-said-more-${pluginId}`} onClick={() => setDetails((d) => !d)}>
              {details ? 'Hide details' : 'Details'}
            </SettingsButton>
          ) : undefined}
        >
          <span data-testid={`plugin-runs-on-said-${pluginId}`}>{said.words}</span>
          {details && said.more && <span className="plugin-runs-on-said-more" data-testid={`plugin-runs-on-said-detail-${pluginId}`}>{said.more}</span>}
        </SettingsNotice>
      )}
    </SettingsGroup>
  );
}

/** The help sentence, with the words of its link (the server names them) as a link that opens in a new tab. */
function linkedHelp(help: string, link: { text: string; href: string } | undefined): ReactNode {
  const at = link ? help.indexOf(link.text) : -1;
  if (!link || at < 0) return help;
  return (
    <>
      {help.slice(0, at)}
      <a className="plugin-runs-on-help-link" href={link.href} target="_blank" rel="noreferrer" data-testid="plugin-runs-on-help-link">{link.text}</a>
      {help.slice(at + link.text.length)}
    </>
  );
}
