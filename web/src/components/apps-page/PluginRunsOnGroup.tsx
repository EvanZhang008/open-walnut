/**
 * A plugin's one "Runs on" row on its page (experiment `plugin_backend_on_host`; with it off the
 * page keeps the jobs' own row of today, PluginJobsControls): a group named Machine, whose row
 * names the machine (Automatic by default, "(automatic)" after the name while it is) and the one
 * line that says why, in the warning tone while it cannot run. The key opens the machine picker
 * (hosts/MachinePicker.tsx). Every word comes from the server (src/core/plugins/runs-on-view.ts);
 * a pick is the jobs' own write (PUT .../jobs/run-on, which also places the backend).
 *
 * Two answers of the server show here as the page's notices do (SettingsNotice): the words a pick
 * on the machine that led before carries, and those of "Sign in here", the one key a hold offers
 * (its sign-in changed on another machine, so it runs only there until it is signed in here again).
 * A plugin with jobs adds where its jobs stand when that is not "running" (the jobs view's line).
 */
import { useEffect, useId, useState } from 'react';
import { SettingsGroup, SettingsNotice, SettingsRow } from '@/components/settings/SettingsSection';
import { SettingsButton } from '@/components/settings/inputs/SettingsButton';
import { MachinePicker } from '@/components/hosts/MachinePicker';
import { putRunsOn, signInHere } from '@/api/plugin-runs-on';
import { refreshPluginRunsOn, usePluginRunsOn } from '@/hooks/usePluginRunsOn';
import { saveErrorMessage } from '@/components/settings/settings-pane-context';
import { installHoverTip } from '@/components/common/hover-tip';

export function PluginRunsOnGroup({ pluginId, jobsLine }: {
  pluginId: string;
  /** Where its jobs stand, when it has jobs and they do not run as asked (PluginJobsControls). */
  jobsLine?: string | null;
}) {
  const view = usePluginRunsOn(pluginId);
  const [busy, setBusy] = useState<'pick' | 'sign-in' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<{ kind: 'info' | 'success'; words: string } | null>(null);
  const helpId = useId();
  const signInWhyId = useId();
  // Sign in here says what it does the moment the pointer or the focus is on it (hover-tip.ts).
  useEffect(() => { if (view?.hold) installHoverTip(); }, [view?.hold]);
  if (!view) return null;

  const pick = async (key: string) => {
    setBusy('pick');
    setError(null);
    setSaid(null);
    try {
      const answer = await putRunsOn(pluginId, key);
      if (answer.backend) setSaid({ kind: 'info', words: answer.backend });
    } catch (err) {
      setError(saveErrorMessage(err));
    } finally {
      await refreshPluginRunsOn(pluginId);
      setBusy(null);
    }
  };
  const signIn = async () => {
    setBusy('sign-in');
    setError(null);
    setSaid(null);
    try {
      const answer = await signInHere(pluginId);
      if (answer.backend) setSaid({ kind: 'success', words: answer.backend });
    } catch (err) {
      setError(saveErrorMessage(err));
    } finally {
      await refreshPluginRunsOn(pluginId);
      setBusy(null);
    }
  };

  const help = jobsLine ? `${view.help.text} ${jobsLine}` : view.help.text;
  return (
    <SettingsGroup heading="Machine" className="apps-detail-group" data-testid={`plugin-machine-${pluginId}`}>
      <SettingsRow
        label="Runs on"
        help={<span id={helpId} data-testid={`plugin-runs-on-help-${pluginId}`}>{help}</span>}
        state={view.help.tone === 'warning' ? 'warning' : undefined}
        error={error ?? undefined}
        data-testid={`plugin-runs-on-${pluginId}`}
        data-state-of={view.state}
        data-away={view.away ? 'true' : undefined}
        data-hold={view.hold ? 'true' : undefined}
        control={
          <>
            {view.hold && (
              <SettingsButton
                data-testid={`plugin-runs-on-sign-in-${pluginId}`}
                data-tip={view.hold.actionTitle}
                data-tip-side="below"
                aria-describedby={signInWhyId}
                busy={busy === 'sign-in'}
                busyLabel="Signing in..."
                holdFocus
                onClick={() => void signIn()}
              >
                {view.hold.action}
              </SettingsButton>
            )}
            {view.hold && <span id={signInWhyId} hidden>{view.hold.actionTitle}</span>}
            <MachinePicker
              label={view.button.label}
              heading="Runs on"
              ariaLabel="Runs on"
              options={view.options}
              disabled={view.button.disabled}
              busy={busy === 'pick'}
              describedBy={helpId}
              testId={`plugin-runs-on-key-${pluginId}`}
              onPick={(key) => void pick(key)}
            />
          </>
        }
      />
      {said && (
        <SettingsNotice kind={said.kind} onClose={() => setSaid(null)}>
          <span data-testid={`plugin-runs-on-said-${pluginId}`}>{said.words}</span>
        </SettingsNotice>
      )}
    </SettingsGroup>
  );
}
