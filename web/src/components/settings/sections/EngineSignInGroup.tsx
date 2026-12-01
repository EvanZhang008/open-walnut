/**
 * Settings > Sessions, "<Engine> sign-in" (below "Engines in the model picker"): one row per host
 * Walnut knows, this machine first, each saying whether the engine's CLI there is signed in, how,
 * or not installed, with the one step that fixes it (EngineSignInRow). Always shown: the picker's
 * tick only decides whether the picker offers the engine, while a sign-in belongs to the host and
 * an older session there still needs it. Opening it dials no host (the server lists the open links
 * only); a host not connected reads so until its row is checked.
 */
import { useEffect, useState } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { SettingsGroup, SettingsNotice, SettingsRow } from '../SettingsSection';
import { SettingsButton } from '../inputs/SettingsButton';
import { log } from '@/utils/log';
import { useEngineCatalog } from '@/hooks/useEngineCatalog';
import { engineSignInHosts, type EngineSignInStatus } from '@/api/engine-sign-in';
import { EngineSignInRow } from './EngineSignInRow';
import { EngineApiKeyRow } from './EngineApiKeyRow';
import { ENGINE_SIGN_IN_UI, expireSignInRequest, settingsKeySet, signInGroupId, useSignInRequest, type SignInEngine } from './engine-sign-in-model';

export function EngineSignInGroup({ engine }: { engine: SignInEngine }) {
  // Its own switch is off (src/core/agents/engine-switch-gate.ts): no host is asked, the group says why.
  const off = useEngineCatalog().find((e) => e.id === engine)?.off;
  return off ? <EngineOffGroup engine={engine} /> : <EngineSignInRows engine={engine} />;
}

function EngineOffGroup({ engine }: { engine: SignInEngine }) {
  const ui = ENGINE_SIGN_IN_UI[engine];
  return (
    <SettingsGroup id={signInGroupId(engine)} heading={`${ui.name} sign-in`} data-testid={`engine-sign-in-group-${engine}`}>
      <SettingsRow
        label={`${ui.name} is off`}
        help={`Turn on "${ui.name} engine" in Settings > Experimental to install it, sign it in and run it.`}
        data-testid="engine-sign-in-off"
      />
      <RiskNotice engine={engine} />
    </SettingsGroup>
  );
}

/** What Antigravity's terms say about a sign-in used this way (engine-sign-in-model.ts accountRisk). */
function RiskNotice({ engine }: { engine: SignInEngine }) {
  const risk = ENGINE_SIGN_IN_UI[engine].accountRisk;
  return (
    <SettingsNotice kind="info" role="note">
      <span data-testid="engine-sign-in-risk">{risk.text}{' '}
        <a href={risk.url} target="_blank" rel="noopener noreferrer">Antigravity terms</a></span>
    </SettingsNotice>
  );
}

function EngineSignInRows({ engine }: { engine: SignInEngine }) {
  const ui = ENGINE_SIGN_IN_UI[engine];
  const [hosts, setHosts] = useState<EngineSignInStatus[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const request = useSignInRequest();
  const [keyFocus, setKeyFocus] = useState(0);

  const load = useLeanCallback(async () => {
    setLoading(true);
    try {
      const r = await engineSignInHosts(engine);
      setHosts(r.hosts);
      setError(null);
      // The chat's ask for a host this list does not hold ends here (it never starts a sign-in later).
      if (expireSignInRequest(engine, r.hosts)) log.info('settings', 'engine sign-in link named no listed host: dropped', { engine });
    } catch (err) {
      log.warn('settings', 'engine sign-in hosts read failed', { engine, error: String(err) });
      setError(`Could not read the hosts: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setLoading(false);
    }
  }, [engine]);
  useEffect(() => { void load(); }, [load]);

  const onStatus = useLeanCallback((s: EngineSignInStatus) => {
    setHosts((prev) => prev?.map((h) => (h.host === s.host ? s : h)) ?? prev);
  }, []);

  return (
    <SettingsGroup
      id={signInGroupId(engine)}
      heading={`${ui.name} sign-in`}
      description={`${ui.name} signs in once on each machine; its sessions there use that sign-in.`}
      data-testid={`engine-sign-in-group-${engine}`}
    >
      {/* Before any row: what a sign-in with the account can cost. */}
      <RiskNotice engine={engine} />
      {hosts?.map((s) => (
        <EngineSignInRow key={s.host} engine={engine} status={s} onStatus={onStatus} onUseKey={() => setKeyFocus((n) => n + 1)} request={request} />
      ))}
      {/* The key is one setting for every machine: one row, after the machines. */}
      {hosts && hosts.length > 0 && (
        <EngineApiKeyRow engine={engine} set={settingsKeySet(hosts)} host={hosts[0]!.host} onChanged={() => void load()} focusNonce={keyFocus} />
      )}
      {!hosts && !error && <SettingsRow label="Reading the hosts..." />}
      {error && (
        <SettingsRow
          label="Hosts not read"
          error={error}
          control={<SettingsButton onClick={() => void load()} busy={loading} busyLabel="Reading...">Try again</SettingsButton>}
        />
      )}
    </SettingsGroup>
  );
}
