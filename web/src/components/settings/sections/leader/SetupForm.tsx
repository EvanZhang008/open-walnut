/**
 * Before a setup is saved (SetupPanel.tsx): "1. Witnesses", three places picked from the page's list (the standby host,
 * the companion and one more host to start with), and "2. Check", run once three are picked and again on each change
 * (changes nothing), with "Save setup" under it. A slot left empty because its place could not be picked when the panel
 * opened (a host's service restarting) takes the first pick once the place can be, unless the person picked in it. A
 * check whose room is still being measured is asked again shortly, one
 * that refused every little while, and one whose picked places changed (a host dialed in) at once, the last answer
 * staying in view meanwhile. A check answer for an earlier pick, or one after the panel closed, is dropped. The save is
 * refused by the server unless every row is ready.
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
/** A refused check is asked again this often while the panel is open (a witness put right on its host). */
const RECHECK_REFUSED_MS = 15_000;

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
  // What the page knows of each picked place: a change (a host that dialed in, one turned off) asks again.
  const facts = picks.map((k) => { const p = places.find((x) => x.key === k); return p ? `${p.beforeLead}:${p.why ?? ''}:${p.machine ?? ''}` : '-'; }).join('|');
  const lastKey = useRef<string | null>(null);
  // The slots the person picked in: never filled in for them.
  const touched = useRef(new Set<number>());
  const offered = places.map((p) => `${p.key}:${p.why ?? ''}`).join('|');
  useEffect(() => {
    const first = defaultPicks(places, host);
    setPicks((prev) => {
      const next = prev.map((k, i) => (k || touched.current.has(i) || !first[i] || prev.includes(first[i]) ? k : first[i]!));
      return next.every((k, i) => k === prev[i]) ? prev : next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `offered` is the places
  }, [host, offered]);

  // One check per pick; an answer for an earlier pick is dropped, a room still being measured is asked again soon,
  // and a refused check every little while.
  useEffect(() => {
    if (lastKey.current !== key) { setCheck(null); setCheckError(null); lastKey.current = key; }
    if (!full) return undefined;
    const n = ++asked.current;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const ask = () => {
      void checkSetup(host, picks as string[]).then((r) => {
        if (asked.current !== n) return;
        setCheck(r.check);
        setCheckError(null);
        if (r.check.rows.some((row) => row.state === 'checking')) timer = setTimeout(ask, RECHECK_MS);
        else if (!r.check.ready) timer = setTimeout(ask, RECHECK_REFUSED_MS);
      }, (err: unknown) => {
        if (asked.current !== n) return;
        log.debug('leader-setup', 'check failed', { host, error: messageOf(err) });
        setCheckError(messageOf(err));
      });
    };
    ask();
    // An answer that comes after this (a new pick, the panel closed) arms nothing.
    return () => { asked.current++; if (timer) clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is the picks, `facts` what the page knows of them
  }, [host, key, facts, full]);

  const pick = (slot: number, k: string) => { touched.current.add(slot); setPicks((prev) => prev.map((p, i) => (i === slot ? k : p))); };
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
