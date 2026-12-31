/**
 * The task menus' private row (the board's kebab and the session header's), on the menu's first
 * level: "Make private (local)" on a synced task, or where a kept one stands, collapsed to one
 * line, and on click what can change (a synced task can become local and stay in its project):
 *
 *   - a synced task: "Make local" with what happens to its copy there: keep it as it is, archive
 *     it, or neutralize it (title and text replaced, then archived);
 *   - a task kept local: why (the one line the server stores), "Sync to <service>", and for one
 *     turned local whose copy is still there, archive or neutralize that copy.
 *
 * Shown only for a task whose project syncs (or that syncs itself). Writes go to
 * /api/v1/tasks/:id/make-local | sync-to-project | outside-copy; the task row updates from the
 * task:updated event.
 */
import { useState } from 'react';
import type { SyncHold, Task } from '@open-walnut/core';
import { DisclosureChevron } from '@/components/controls';
import { ICON_EYE_OFF, ICON_FOLDER, ICON_LOCK, ICON_REFRESH, ICON_UNLOCK } from '../common/Icons';
import { useIntegrations, getIntegrationMeta } from '@/hooks/useIntegrations';
import { useProjectRegistry } from '@/hooks/useProjectRegistry';
import { changeOutsideCopy, makeTaskLocal, syncTaskToProject, type OutsideCopyAction } from '@/api/private-tasks';
import { log } from '@/utils/log';
import { useOptionalNotificationActions } from '@/contexts/notifications/notification-context';
import { keptLine, syncStanding } from './private-task-model';
import '@/styles/subtask-pill.css';
import '@/styles/session-kebab-groups.css';


type TaskLike = Pick<Task, 'id' | 'source' | 'project'> & { sync_hold?: SyncHold };

export function TaskSyncMenuRows({ task, afterAction, onError }: {
  task: TaskLike;
  /** Close the host menu. */
  afterAction: () => void;
  /** Show a failure the user should read; default a toast. Logged either way. */
  onError?: (message: string) => void;
}) {
  const integrations = useIntegrations();
  const { sourceByName, loaded: registryLoaded } = useProjectRegistry();
  const [expanded, setExpanded] = useState(false);
  const notify = useOptionalNotificationActions()?.notify;
  const standing = syncStanding(task, sourceByName.get((task.project ?? '').trim().toLowerCase()), registryLoaded);
  if (standing.kind === 'local') return null;
  const name = (source: string) => getIntegrationMeta(integrations, source)?.name ?? source;
  const service = name(standing.service);
  const run = (what: string, work: () => Promise<unknown>) => {
    log.info('tasks', `private tasks: ${what}`, { taskId: task.id });
    work().catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      log.warn('tasks', `private tasks: ${what} failed`, { taskId: task.id, error: message });
      if (onError) onError(message);
      else notify?.({ kind: 'operation-error', toastReason: 'failure', severity: 'warning', title: 'Sync not changed', body: message, persistent: false, dedupKey: `private-task-${task.id}` });
    });
    afterAction();
  };
  const makeLocal = (outside: OutsideCopyAction) => run(`make local (${outside})`, () => makeTaskLocal(task.id, outside));
  const outsideKept = standing.kind === 'kept' && standing.hold?.outside?.state === 'kept';
  const summary = standing.kind === 'synced' ? 'Make private (local)…'
    : standing.kind === 'checking' ? 'Checking…'
    : `Local, not in ${service}`;
  const line = keptLine(standing, name);
  return (
    <>
      <div className={`task-kebab-team${expanded ? ' open' : ''}`} data-testid="kebab-sync" data-sync-kind={standing.kind}>
        <button
          type="button"
          className="task-kebab-item task-kebab-team-toggle"
          data-testid="kebab-sync-toggle"
          aria-expanded={expanded}
          data-choice-exempt="a menu row that opens its sub-rows in place, with the shared DisclosureChevron"
          title={line || summary}
          onClick={(e) => { e.stopPropagation(); setExpanded((v) => !v); }}
        >
          <span className="task-kebab-icon">{ICON_LOCK}</span>
          <span className={`task-kebab-team-label${standing.kind === 'synced' ? ' with-hint' : ''}`}>{summary}</span>
          {/* Where it syncs to stands where a group's hint stands in this menu: at the right, before the chevron. */}
          {standing.kind === 'synced' && <span className="task-kebab-group-hint"> syncs to {service}</span>}
          <DisclosureChevron open={expanded} />
        </button>
        {expanded && (
          <div className="task-kebab-team-rows" data-testid="kebab-sync-rows">
            {line && <div className="task-kebab-item task-kebab-info task-sync-line" data-testid="kebab-sync-line">{line}</div>}
            {standing.kind === 'synced' && (
              <>
                <button type="button" className="task-kebab-item" data-testid="kebab-make-local-keep"
                  title={`Stop syncing; its copy in ${service} stays as it is and is no longer updated`}
                  onClick={(e) => { e.stopPropagation(); makeLocal('keep'); }}>
                  <span className="task-kebab-icon" aria-hidden="true">{ICON_UNLOCK}</span>
                  <span>Make local, keep its copy in {service}</span>
                </button>
                <button type="button" className="task-kebab-item" data-testid="kebab-make-local-archive"
                  title={`Stop syncing and close its copy in ${service}`}
                  onClick={(e) => { e.stopPropagation(); makeLocal('archive'); }}>
                  <span className="task-kebab-icon" aria-hidden="true">{ICON_FOLDER}</span>
                  <span>Make local, archive it in {service}</span>
                </button>
                <button type="button" className="task-kebab-item" data-testid="kebab-make-local-neutralize"
                  title={`Stop syncing, replace its title and text in ${service} with nothing of the task, then close it`}
                  onClick={(e) => { e.stopPropagation(); makeLocal('neutralize'); }}>
                  <span className="task-kebab-icon" aria-hidden="true">{ICON_EYE_OFF}</span>
                  <span>Make local, erase its text in {service}</span>
                </button>
              </>
            )}
            {/* A task whose project syncs nowhere now has nothing to send it to (the server's 409 project_local): the line above says why. */}
            {(standing.kind === 'checking' || (standing.kind === 'kept' && standing.projectSyncs)) && (
              <button type="button" className="task-kebab-item" data-testid="kebab-sync-to-project"
                title={`Send this task to ${service} now`}
                onClick={(e) => { e.stopPropagation(); run('sync to project', () => syncTaskToProject(task.id)); }}>
                <span className="task-kebab-icon" aria-hidden="true">{ICON_REFRESH}</span>
                <span>Sync to {service}</span>
              </button>
            )}
            {outsideKept && (
              <>
                <button type="button" className="task-kebab-item" data-testid="kebab-outside-archive"
                  title={`Close the copy it left in ${service}`}
                  onClick={(e) => { e.stopPropagation(); run('archive outside copy', () => changeOutsideCopy(task.id, 'archive')); }}>
                  <span className="task-kebab-icon" aria-hidden="true">{ICON_FOLDER}</span>
                  <span>Archive its copy in {service}</span>
                </button>
                <button type="button" className="task-kebab-item" data-testid="kebab-outside-neutralize"
                  title={`Replace the title and text of the copy it left in ${service}, then close it`}
                  onClick={(e) => { e.stopPropagation(); run('neutralize outside copy', () => changeOutsideCopy(task.id, 'neutralize')); }}>
                  <span className="task-kebab-icon" aria-hidden="true">{ICON_EYE_OFF}</span>
                  <span>Erase the text of its copy in {service}</span>
                </button>
              </>
            )}
            {standing.kind === 'kept' && !standing.hold && (
              <button type="button" className="task-kebab-item" data-testid="kebab-keep-local"
                title="Mark it Local by choice: Walnut never offers it to the service"
                onClick={(e) => { e.stopPropagation(); makeLocal('keep'); }}>
                <span className="task-kebab-icon" aria-hidden="true">{ICON_LOCK}</span>
                <span>Keep it local</span>
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}
