/**
 * Before a setup is saved (SetupPanel.tsx): "1. Witnesses", three places picked from the page's list (the standby host,
 * the companion and one more host to start with), and "2. Check", run once three are picked and again on each change
 * (changes nothing), with "Save setup" under it. A check whose room is still being measured is asked again shortly. A
 * check answer for an earlier pick is dropped. The save is refused by the server unless every row is ready.
 */
import { useEffect, useRef, useState } from 'react';
import { checkSetup, saveSetup, type SetupCheck, type SetupPlace } from '@/api/leader-hosts';
import { NoticeStatus } from '@/components/common/NoticeCard';
import { log } from '@/utils/log';
import { SettingsRow } from '../../SettingsSection';
import { SettingsButton } from '../../inputs/SettingsButton';
import { DetailsPart } from '../DetailsPart';
import type { Names } from './leader-hosts-model';
import { checkSummary, defaultPicks, placeWhere, setupRowWords } from './setup-model';
import { WitnessPicker } from './WitnessPicker';

const RECHECK_MS = 2_000;

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function SetupForm({ host, name, places, names, onSaved }: { host: string; name: string; places: readonly SetupPlace[]; names: Names; onSaved: () => void }) {
  const [picks, setPicks] = useState<Array<string | null>>(() => defaultPicks(places, host));
  const [check, setCheck] = useState<SetupCheck | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const asked = useRef(0);
  const full = picks.every((p): p is string => !!p);
  const key = picks.join('|');

  // One check per pick; an answer for an earlier pick is dropped, and a room still being measured is asked again.
  useEffect(() => {
    setCheck(null);
    setCheckError(null);
    if (!full) return undefined;
    const n = ++asked.current;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const ask = () => {
      void checkSetup(host, picks as string[]).then((r) => {
        if (asked.current !== n) return;
        setCheck(r.check);
        if (r.check.rows.some((row) => row.state === 'checking')) timer = setTimeout(ask, RECHECK_MS);
      }, (err: unknown) => {
        if (asked.current !== n) return;
        log.debug('leader-setup', 'check failed', { host, error: messageOf(err) });
        setCheckError(messageOf(err));
      });
    };
    ask();
    return () => { if (timer) clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is the picks
  }, [host, key, full]);

  const pick = (slot: number, k: string) => setPicks((prev) => prev.map((p, i) => (i === slot ? k : p)));
  const save = async () => {
    if (!check?.ready || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await saveSetup(host, picks as string[]);
      onSaved();
    } catch (err) {
      setSaveError(messageOf(err));
    } finally {
      setSaving(false);
    }
  };
  const picked = picks.filter(Boolean).length;
  return (
    <>
      <DetailsPart id="setup-witnesses" title="1. Witnesses" defaultOpen>
        {() => (
          <div className="rh-leader-rows" data-testid="rh-setup-witnesses">
            {picks.map((k, slot) => (
              <SettingsRow
                key={slot}
                label={`Witness ${slot + 1}`}
                help={<span className="rh-leader-line">{placeWhere(places.find((p) => p.key === k))}</span>}
                control={<WitnessPicker slot={slot} places={places} picks={picks} names={names} disabled={saving} onPick={(next) => pick(slot, next)} />}
              />
            ))}
          </div>
        )}
      </DetailsPart>
      <DetailsPart id="setup-check" title="2. Check" summary={checkSummary(check, picked)} defaultOpen>
        {() => (
          <div className="rh-leader-rows" data-testid="rh-setup-check" aria-busy={full && (!check || check.rows.some((r) => r.state === 'checking'))}>
            {check?.rows.map((r) => {
              const w = setupRowWords(r, name, names);
              return (
                <SettingsRow
                  key={r.key}
                  data-testid={`rh-setup-row-${r.key}`}
                  data-check-state={r.state}
                  label={w.title}
                  help={<span className="rh-leader-line">{w.line}</span>}
                  control={<NoticeStatus tone={w.tone} whole>{w.word}</NoticeStatus>}
                />
              );
            })}
            <SettingsRow
              label="Save setup"
              help={<span className="rh-leader-line" data-testid="rh-setup-summary" role="status">{checkError ?? saveError ?? checkSummary(check, picked)}</span>}
              control={
                <SettingsButton variant="primary" holdFocus busy={saving} busyLabel="Saving..." reserve={['Save setup', 'Saving...']} disabled={!check?.ready} data-testid="rh-setup-save" onClick={() => void save()}>
                  Save setup
                </SettingsButton>
              }
            />
          </div>
        )}
      </DetailsPart>
    </>
  );
}
