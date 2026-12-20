/**
 * The Mail plugin's routers, on its page in Apps (2026-11-14, the user: this can be set in the
 * plugin's settings too, the router is something the plugin provides): every mailbox comes with a
 * router, and the folders that router watches are set here, the Inbox by default.
 *
 * One router can read several mailboxes, so each router is one block: its name and state, the
 * mailboxes it reads, and the folders it watches. Settings opens the router's one settings dialog
 * (RouterSettingsDialog), the same one its Org node opens, where the folders are picked from the
 * mailboxes' own folder lists: one form and one saved value.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import type { Task } from '@open-walnut/core';
import { listMailAccounts, type MailAccountDto } from '@/api/mail';
import { EmptyState, LoadingState, UnavailableState } from '@/components/common/EmptyState';
import { useTasksContextSafe } from '@/contexts/TasksContext';
import { folderList } from '@/components/org/RouterFolderPicker';
import { RouterSettingsDialog } from '@/components/org/RouterSettingsDialog';
import { areaIdWords } from '@/components/org/org-channels-model';
import { FitButton, HeaderFitMore, useHeaderFit } from '@/components/common/HeaderFit';
import { ICON_GEAR, ICON_OPEN_APP } from '@/components/common/Icons';
import {
  accountAreaKey, refreshRouterAreas, routerAccountAreas, routerAreaFolders, routerAreaRouters, useRouterAreaNames, useRouterAreasReadState,
} from '@/components/org/router-area-names';
import './mail-router-settings.css';

export interface MailRouterBlock {
  /** The router's task id ('' when the area has no router yet). */
  routerId: string;
  areaId: string;
  name: string;
  /** Paused or Ready from its task; Closed for a router that was completed; null while its task is not loaded. */
  state: 'Paused' | 'Ready' | 'Closed' | null;
  accounts: Array<{ accountId: string; label: string }>;
  /** The saved folders ([] = the Inbox). */
  folders: string[];
}

/** Each router that reads a mailbox, with its mailboxes, in the accounts' order; then the mailboxes no router reads. */
export function mailRouterBlocks(
  accounts: ReadonlyArray<Pick<MailAccountDto, 'accountId' | 'address' | 'displayName'>>,
  accountAreas: Readonly<Record<string, string>>,
  areaRouters: Readonly<Record<string, string>>,
  areaFolders: Readonly<Record<string, readonly string[]>>,
  areaNames: Readonly<Record<string, string>>,
  tasks: readonly Task[],
): { blocks: MailRouterBlock[]; unrouted: Array<{ accountId: string; label: string }> } {
  const byId = new Map(tasks.map((t) => [t.id, t] as const));
  const blocks = new Map<string, MailRouterBlock>();
  const unrouted: Array<{ accountId: string; label: string }> = [];
  for (const account of accounts) {
    const label = (account.address || account.displayName || account.accountId).trim();
    const areaId = accountAreas[accountAreaKey('mail', account.accountId)];
    const routerId = areaId ? areaRouters[areaId] ?? '' : '';
    if (!areaId || !routerId) { unrouted.push({ accountId: account.accountId, label }); continue; }
    let block = blocks.get(areaId);
    if (!block) {
      const task = byId.get(routerId);
      const area = areaNames[areaId] || areaIdWords(areaId);
      block = {
        routerId, areaId,
        name: (task && (task.org_name || task.title)) || `${area} router`,
        state: !task ? null : task.phase === 'COMPLETE' ? 'Closed' : task.router_paused !== false ? 'Paused' : 'Ready',
        accounts: [],
        folders: [...(areaFolders[areaId] ?? [])],
      };
      blocks.set(areaId, block);
    }
    block.accounts.push({ accountId: account.accountId, label });
  }
  return { blocks: [...blocks.values()], unrouted };
}

export function MailRouterSettings() {
  const tasks = useTasksContextSafe()?.tasks;
  const [accounts, setAccounts] = useState<MailAccountDto[] | null>(null);
  const [failed, setFailed] = useState(false);
  // Re-renders on every areas read (the names hook hears each one); the read itself is asked for here.
  const areaNames = useRouterAreaNames([]);
  const areasRead = useRouterAreasReadState();
  useEffect(() => {
    let live = true;
    refreshRouterAreas();
    listMailAccounts()
      .then((r) => { if (live) setAccounts(r?.accounts ?? []); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, []);
  const { blocks, unrouted } = useMemo(
    () => mailRouterBlocks(accounts ?? [], routerAccountAreas(), routerAreaRouters(), routerAreaFolders(), areaNames, tasks ?? []),
    // The module-level reads change together with the names, which this hook hears.
    [accounts, areaNames, tasks],
  );

  if (failed) return <UnavailableState title="Couldn't read the mailboxes" hint="Reload the page to try again." testId="mail-router-settings" />;
  // Until the routers are read, no mailbox is called unrouted.
  if (areasRead === 'failed' && !Object.keys(areaNames).length) return <UnavailableState title="Couldn't read the routers" hint="Reload the page to try again." testId="mail-router-settings" />;
  if (!accounts || areasRead === 'pending') return <LoadingState title="Reading the mailboxes…" testId="mail-router-settings" />;
  return (
    <div className="mail-router-settings" data-testid="mail-router-settings">
      <p className="mail-router-lead">Each mailbox comes with a router. It reads the new mail in the folders it watches and hands each one to the task that owns it.</p>
      {blocks.length === 0 && unrouted.length === 0 && <EmptyState title="No mailbox yet" hint="Add one in Mail." />}
      {blocks.map((block) => <MailRouterBlockView key={block.routerId} block={block} router={(tasks ?? []).find((t) => t.id === block.routerId)} tasks={tasks ?? []} tasksLoading={!tasks} />)}
      {unrouted.length > 0 && (
        <div className="mail-router-block is-unrouted" data-testid="mail-router-unrouted">
          <div className="mail-router-head"><span className="mail-router-name">No router yet</span></div>{/* empty-state-ok: the heading of a block that lists accounts */}
          <ul className="mail-router-accounts">{unrouted.map((a) => <li key={a.accountId} data-account={a.accountId}>{a.label}</li>)}</ul>
          <p className="mail-router-hint">Its router is set up with its next new mail.</p>
        </div>
      )}
    </div>
  );
}

function OrgLink({ routerId }: { routerId: string }) {
  const routed = useInRouterContext();
  const to = `/org?node=${encodeURIComponent(`router:${routerId}`)}`;
  // Folds with the header's buttons (HeaderFit): its words go first, then it goes into More.
  const props = { className: 'mail-router-open', 'data-testid': 'mail-router-open-org', 'data-fit-button': '2', 'aria-label': 'Open in Org' };
  const body = <><span className="header-fit-icon" aria-hidden="true">{ICON_OPEN_APP}</span><span data-fit-label="">Open in Org</span></>;
  return routed ? <Link to={to} {...props}>{body}</Link> : <a href={to} {...props}>{body}</a>;
}

/** The saved folders in words: a role by its name, a folder by the last part of its id. */
export function foldersInWords(entries: readonly string[]): string {
  const ROLE: Record<string, string> = { inbox: 'Inbox', archive: 'Archive', sent: 'Sent', drafts: 'Drafts', spam: 'Spam', trash: 'Trash' };
  const list = entries.length ? entries : ['inbox'];
  return list.map((one) => ROLE[one.trim().toLowerCase()] ?? one.split(/[/.]/).filter(Boolean).pop() ?? one).join(', ');
}

function MailRouterBlockView({ block, router, tasks, tasksLoading }: { block: MailRouterBlock; router: Task | undefined; tasks: readonly Task[]; tasksLoading: boolean }) {
  const [open, setOpen] = useState(false);
  const headRef = useHeaderFit();
  return (
    <div className="mail-router-block" data-testid="mail-router-block" data-router-id={block.routerId}>
      <div className="mail-router-head" ref={headRef} data-fit-header="" data-fit-top="">
        <span className="mail-router-name wn-title" data-fit-title="">{block.name}</span>
        {block.state && <span className={`mail-router-state is-${block.state.toLowerCase()}`} data-testid="mail-router-state" data-fit-sub="">{block.state}</span>}
        <span className="mail-router-actions" data-fit-actions="">
          <OrgLink routerId={block.routerId} />
          <FitButton icon={ICON_GEAR} label="Settings" data-testid="mail-router-open-settings" aria-haspopup="dialog" aria-expanded={open} disabled={!router} onClick={() => setOpen(true)} />
          <HeaderFitMore testId="mail-router-more" />
        </span>
      </div>
      <ul className="mail-router-accounts" data-testid="mail-router-accounts">
        {block.accounts.map((a) => <li key={a.accountId} data-account={a.accountId}>{a.label}</li>)}
      </ul>
      <p className="mail-router-hint" data-testid="mail-router-folders-line">Watches {folderList(block.folders).length ? foldersInWords(folderList(block.folders)) : 'Inbox'}</p>
      {open && router && <RouterSettingsDialog router={router} tasks={tasks} tasksLoading={tasksLoading} onClose={() => setOpen(false)} />}
    </div>
  );
}
