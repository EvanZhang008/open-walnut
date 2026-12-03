/**
 * "Reached from other machines" in This Mac's Details: this machine's own host row, folded out of the list (see
 * own-host-fold.ts). It says the address the next main Walnut reaches this machine by and why the row stays; for an
 * SSH row its Edit opens Hostname, User and Port, saved as the page saves an SSH host (useSshHostEditor), with Cancel
 * putting back what was there. The Walnut the row runs (its tunnel, HostServersGroup.tsx) follows as a part of its own,
 * "Walnut and tunnel", as in that row's own Details. No Remove, no Turn off: a switch needs the row (the server refuses
 * both while leader_switch names this machine).
 */
import { useEffect, useRef } from 'react';
import { SettingsRow } from '../../SettingsSection';
import { NumberInput } from '../../inputs/NumberInput';
import { SettingsButton } from '../../inputs/SettingsButton';
import { DetailsPart } from '../DetailsPart';
import { HostServerPart } from '../HostServersGroup';
import { useHostSettings } from '../host-settings-data';
import { hostnameProblem } from '../host-row-model';
import type { HostEntry } from '../remote-hosts-model';
import { OWN_ROW_JOINED, OWN_ROW_PART_TITLE, OWN_ROW_REASON, OWN_ROW_SERVER_TITLE, ownRowAddress } from './own-host-fold';

interface Props {
  /** The row's key in config.yaml's hosts. */
  hostKey: string;
  /** Its SSH row in the page's editor; null for a machine that joined with a link (nothing of it to edit here). */
  host: HostEntry | null;
  editing: boolean;
  onEdit: (open: boolean) => void;
  onField: <K extends keyof HostEntry>(field: K, value: HostEntry[K]) => void;
  onHostnameLeft: () => void;
}

type Address = Pick<HostEntry, 'hostname' | 'user' | 'port'>;

export function OwnHostRowPart(props: Props) {
  return (
    <>
      {props.host ? <SshAddressPart {...props} host={props.host} /> : <JoinedPart hostKey={props.hostKey} />}
      <OwnRowServerPart hostKey={props.hostKey} />
    </>
  );
}

function JoinedPart({ hostKey }: { hostKey: string }) {
  return (
    <DetailsPart id="reached" title={OWN_ROW_PART_TITLE} summary={OWN_ROW_JOINED} defaultOpen={false} titleTestId="own-host-row-title">
      {() => (
        <div data-testid="own-host-row">
          <SettingsRow label={<span className="settings-addons-mono" data-testid="own-host-row-address">{hostKey}</span>} help={`${OWN_ROW_JOINED}. ${OWN_ROW_REASON}`} />
        </div>
      )}
    </DetailsPart>
  );
}

function SshAddressPart({ host, editing, onEdit, onField, onHostnameLeft }: Props & { host: HostEntry }) {
  const address = ownRowAddress(host);
  // A blank or bad hostname holds every host save of the page (useSshHostEditor `held`), and this row has no Remove:
  // Done waits until it is a host again, Cancel puts back what was there, and the closed part says what is wrong.
  const problem = !host.hostname.trim() ? 'Type the hostname other machines reach this machine by.' : hostnameProblem(host.hostname);
  // What the row held when Edit opened.
  const before = useRef<Address | null>(null);
  const put = (a: Address) => { onField('hostname', a.hostname); onField('user', a.user); onField('port', a.port); };
  const latest = useRef({ problem, editing, put, onEdit });
  latest.current = { problem, editing, put, onEdit };
  // The Details closed on a draft that holds every save: what was there comes back, so nothing waits unseen.
  useEffect(() => () => {
    const l = latest.current;
    if (l.editing && l.problem && before.current) { l.put(before.current); l.onEdit(false); }
  }, []);
  const open = () => { before.current = { hostname: host.hostname, user: host.user, port: host.port }; onEdit(true); };
  const cancel = () => { if (before.current) put(before.current); onEdit(false); };
  const text = (field: 'hostname' | 'user', label: string, placeholder: string, size: 'short' | 'long', mono: boolean) => (
    <SettingsRow
      label={label}
      htmlFor={`own-row-${field}`}
      indent
      wide={size === 'long'}
      error={field === 'hostname' ? problem ?? undefined : undefined}
      control={
        <input
          id={`own-row-${field}`}
          type="text"
          data-no-draft="autosave"
          className={`settings-input settings-input--${size}${mono ? ' settings-input--mono' : ''}`}
          value={host[field]}
          onChange={(e) => onField(field, e.target.value)}
          onBlur={() => { if (field === 'hostname') onHostnameLeft(); }}
          placeholder={placeholder}
          spellCheck={false}
          aria-invalid={field === 'hostname' && problem ? true : undefined}
        />
      }
    />
  );
  return (
    <DetailsPart id="reached" title={OWN_ROW_PART_TITLE} summary={problem ?? address} defaultOpen={!!problem} titleTestId="own-host-row-title">
      {() => (
        <div data-testid="own-host-row">
          <SettingsRow
            label={<span className={address ? 'settings-addons-mono' : undefined} data-testid="own-host-row-address">{address || problem}</span>}
            help={OWN_ROW_REASON}
            control={editing ? (
              <>
                <SettingsButton onClick={cancel} data-testid="own-host-row-cancel">Cancel</SettingsButton>
                <SettingsButton onClick={() => onEdit(false)} disabled={!!problem} holdFocus title={problem ?? undefined} data-testid="own-host-row-edit">Done</SettingsButton>
              </>
            ) : <SettingsButton onClick={open} data-testid="own-host-row-edit">Edit</SettingsButton>}
          />
          {editing && (
            <div data-testid="own-host-row-fields">
              {text('hostname', 'Hostname', 'host.example.com', 'long', true)}
              {text('user', 'User', 'Your user name there', 'short', false)}
              <SettingsRow
                label="Port"
                htmlFor="own-row-port"
                indent
                control={<NumberInput id="own-row-port" value={host.port} onChange={(v) => onField('port', v)} min={1} max={65535} />}
              />
            </div>
          )}
        </div>
      )}
    </DetailsPart>
  );
}

/** The Walnut the row runs and its tunnel, its own part (the service, not the row a switch keeps); nothing when it runs none. */
function OwnRowServerPart({ hostKey }: { hostKey: string }) {
  const ctx = useHostSettings();
  if (!ctx?.servers?.data?.hosts.some((h) => h.hostKey === hostKey)) return null;
  return (
    <DetailsPart id="reached-walnut" title={OWN_ROW_SERVER_TITLE} defaultOpen={false} titleTestId="own-host-row-server-title">
      {() => <HostServerPart hostKey={hostKey} />}
    </DetailsPart>
  );
}
