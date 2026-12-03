/**
 * "Reached from other machines" in This Mac's Details: this machine's own host row, folded out of the list (see
 * own-host-fold.ts). It says the address the next main Walnut reaches this machine by and why the row stays, and its
 * Edit opens Hostname, User and Port, saved as the page saves an SSH host (useSshHostEditor); the Walnut the row runs
 * (its tunnel, HostServersGroup.tsx) follows, as in that row's own Details. No Remove, no Turn off: a switch needs the
 * row (the server refuses both while leader_switch names this machine).
 */
import { SettingsRow } from '../../SettingsSection';
import { NumberInput } from '../../inputs/NumberInput';
import { SettingsButton } from '../../inputs/SettingsButton';
import { DetailsPart } from '../DetailsPart';
import { HostServerPart } from '../HostServersGroup';
import { hostnameProblem } from '../host-row-model';
import type { HostEntry } from '../remote-hosts-model';
import { OWN_ROW_PART_TITLE, OWN_ROW_REASON, ownRowAddress } from './own-host-fold';

interface Props {
  host: HostEntry;
  editing: boolean;
  onEdit: (open: boolean) => void;
  onField: <K extends keyof HostEntry>(field: K, value: HostEntry[K]) => void;
  onHostnameLeft: () => void;
}

export function OwnHostRowPart({ host, editing, onEdit, onField, onHostnameLeft }: Props) {
  const address = ownRowAddress(host);
  // A blank or bad hostname holds every host save of the page (useSshHostEditor `held`), and this row has no Remove:
  // Done waits until it is a host again, and the closed part says what is wrong.
  const problem = !host.hostname.trim() ? 'Type the hostname other machines reach this machine by.' : hostnameProblem(host.hostname);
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
            label={<span className="settings-addons-mono" data-testid="own-host-row-address">{address || 'No address set'}</span>}
            help={OWN_ROW_REASON}
            control={<SettingsButton onClick={() => onEdit(!editing)} disabled={editing && !!problem} holdFocus title={editing && problem ? problem : undefined} data-testid="own-host-row-edit">{editing ? 'Done' : 'Edit'}</SettingsButton>}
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
          <HostServerPart hostKey={host.alias} />
        </div>
      )}
    </DetailsPart>
  );
}
