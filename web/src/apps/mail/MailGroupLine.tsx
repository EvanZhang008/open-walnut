/**
 * One group of the grouped inbox: a title line and, under it when open, the group's unread mail.
 *
 * A CLOSED group's line: chevron, name, unread pill, who sent it, the newest mail's time, and under
 * them one line saying what the mail is ABOUT (the server's `summary`: the model's words, or the
 * newest subject), so a group can be judged without opening it. An OPEN group's line is its name and
 * its count alone: the rows right under it already say the senders, the subjects and the newest time,
 * and repeating all three on the line made an open group cluttered (seen 2026-12-08). On hover or
 * keyboard focus two icon buttons sit at the line's end, ✓ (`Mark N read`) and ⋯ (the group's
 * menu), in the time's place; at zero unread there is nothing to mark, so neither ✓ nor the
 * footer's `Mark … read` is drawn. While a bulk read runs, its progress sits in that same place; its
 * RESULT goes to the list's status strip, because a group whose unread all got read leaves the list
 * and would take a result drawn in it (and its Undo) along.
 *
 * Open (the default): every mail in the group as the list's own row (`MailRowView`, one preview
 * line), the older pages read on their own rather than behind a `N more` (since 2026-10-20), so the
 * whole group is there without a press, then a footer with the same two actions as words. A mail opened
 * from here is marked read and its row stays put until the group is closed, so nothing jumps out
 * from under the pointer.
 *
 * The line is a `div role="button"` (Enter / Space toggle it, arrows move between lines); every button
 * inside stops propagation so a press on one never also toggles the group.
 */
import { useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { ContextMenu, type ContextMenuItem } from '@/components/common/ContextMenu';
import { AgentText } from '@/components/common/AgentText';
import '@/styles/agent-links.css';
import type { MailAccountDto, MailMessageDto } from '@/api/mail';
import type { MailGroupItem, MailGroupsScope } from '@/api/mail-groups';
import { filterRuleFor } from './mail-group-filter';
import { groupBusy, slotKey, startBulkRead, stopBulk, useBulkSlot, type BulkTarget } from './mail-bulk-read';
import { formatCount, formatMailTime } from './mail-format';
import { groupsViewKey, requestGroupCard, requestMailFilter } from './mail-groups-bus';
import { filterDefaultsFor } from './mail-filter-defaults';
import {
  CANT_MARK_HERE, FILTER_MENU, FOLDER_FILTER_GROUP_MENU, GROUPS_UPDATING_TITLE, GROUP_ACTIONS_ARIA, IMPORTANT_MENU, RENAME_MENU,
  UNSUBSCRIBE_ELLIPSIS, groupRowAria, markLabel, progressLabel, readOnlyTitle,
} from './mail-groups-copy';
import { groupSampleRows, loadGroupPage, setGroupOpen, useGroupPage } from './mail-groups-store';
import { LoadingState, UnavailableState } from '@/components/common/EmptyState';
import { RETRYING_LINE } from './mail-load-retry';
import { CheckIcon, TwistIcon } from './mail-icons';
import { ICON_MORE } from '@/components/common/Icons';
import { moveInGroupedList } from './mail-list-nav';
import { isOpenRow, MailRowView, selectingInside, usePreviewSkipsWarning } from './MailMessageRow';
import { pairKey, type MailSnapshot } from './mail-store';
import type { MailRowMenuHandle } from './MailRowContextMenu';

export interface GroupNumbers {
  /** The group's unread with the optimistic read overlay applied. */
  unread: number;
  /** Unread in accounts that can change the flag; the press marks these. */
  markable: number;
  rulesRev: string;
  recomputing: boolean;
}

export function MailGroupLine({
  group, numbers, open, scope, snapshot, menu, accounts, onUnsubscribe, unsubBusy,
}: {
  group: MailGroupItem;
  numbers: GroupNumbers;
  open: boolean;
  scope: MailGroupsScope;
  snapshot: MailSnapshot;
  menu: MailRowMenuHandle;
  /** Two or more accounts in a merged view: each row carries its account's mark. */
  accounts: MailAccountDto[] | null;
  onUnsubscribe: (groupId: string, anchor: HTMLElement) => void;
  unsubBusy: boolean;
}) {
  const viewKey = groupsViewKey(scope);
  const target: BulkTarget = { scope, groupId: group.id, groupLabel: group.label };
  const slot = useBulkSlot(slotKey(target));
  const running = !!slot && slot.phase !== 'result';
  const busy = running || groupBusy(viewKey, group.id);
  const page = useGroupPage(scope, group.id);
  const lineRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const summaryPress = useRef(false);
  const [menuPoint, setMenuPoint] = useState<{ x: number; y: number } | null>(null);
  const summaryId = useId();
  const { unread, markable } = numbers;

  const markBlocked = busy || numbers.recomputing || markable === 0;
  const markTitle = numbers.recomputing ? GROUPS_UPDATING_TITLE
    : markable === 0 && unread > 0 ? `${CANT_MARK_HERE}. ${readOnlyTitle(group.readOnlyAccounts)}`
    : group.readOnlyAccounts.length ? `${markLabel(markable)}\n${readOnlyTitle(group.readOnlyAccounts)}`
    : markLabel(markable);
  const mark = () => {
    if (markBlocked) return;
    void startBulkRead(target, { watermark: group.watermark, rulesRev: numbers.rulesRev, total: markable });
  };

  const toggle = () => {
    const next = !open;
    setGroupOpen(scope, group.id, next);
    if (next) void loadGroupPage(scope, group.id, '', 'first', true, true);
  };

  const openMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (menuPoint) { setMenuPoint(null); return; }
    const box = event.currentTarget.getBoundingClientRect();
    setMenuPoint({ x: box.left, y: box.bottom + 2 });
  };
  const card = (kind: 'group-important' | 'rename' | 'group-filter') => {
    const anchor = lineRef.current;
    if (!anchor) return;
    requestGroupCard({
      kind, groupId: group.id, label: group.label, unread, scope, viewKey, anchor,
      ...(kind === 'group-filter' ? { watermark: group.watermark, cannotArchive: group.cannotArchive ?? [] } : {}),
    });
  };
  // "Filter mails like these…": the fields start from the group's own mail (its loaded rows; a closed
  // group's first page is read for it, else its top sender), and the folder from its name. Without
  // the rows the Subject stays empty, and a filter on the sender alone takes its other mail too.
  const openFilter = async () => {
    if (!lineRef.current) return;
    const rows = page.rows.length > 0 ? page.rows : await groupSampleRows(scope, group.id).catch(() => [] as MailMessageDto[]);
    const anchor = lineRef.current;
    if (!anchor?.isConnected) return;
    const top = group.topSenders.find((one) => one.key.includes('@'))?.key;
    const defaults = filterDefaultsFor(rows, { label: group.label, ...(rows.length === 0 && top ? { sender: top } : {}) });
    requestMailFilter({ scope, viewKey, anchor, origin: 'group', draftId: group.id, ...defaults, ...('accountId' in scope ? { accountId: scope.accountId } : {}) });
  };
  const items: ContextMenuItem[] = [
    { key: 'mark', label: markLabel(markable), when: unread > 0, disabled: markBlocked, title: markTitle, onSelect: mark },
    {
      key: 'unsubscribe', label: UNSUBSCRIBE_ELLIPSIS, when: group.unsubscribable > 0, disabled: busy || unsubBusy,
      onSelect: () => { if (lineRef.current) onUnsubscribe(group.id, lineRef.current); },
    },
    { divider: true },
    { key: 'important', label: IMPORTANT_MENU, onSelect: () => card('group-important') },
    { key: 'filter-folder', label: FOLDER_FILTER_GROUP_MENU, onSelect: () => { void openFilter(); } },
    { key: 'filter', label: FILTER_MENU, when: filterRuleFor(group.id, group.label) !== null, onSelect: () => card('group-filter') },
    { key: 'rename', label: RENAME_MENU, onSelect: () => card('rename') },
  ];

  const senders = group.topSenders.map((one) => one.label).join(', ');
  const sameWords = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const summary = group.summary?.trim() || senders;
  // Open, a group's rows are right under its line and say all of this themselves.
  const summaryShown = !!summary && !open;
  const rows = page.rows;
  return (
    <div className={`mail-group${open ? ' open' : ''}`} data-testid="mail-group" data-group-id={group.id}>
      <div
        ref={lineRef}
        role="button"
        tabIndex={0}
        className={`mail-group-row${menuPoint ? ' menu-open' : ''}${running ? ' running' : ''}`}
        data-testid="mail-group-row"
        data-group-id={group.id}
        data-unread={unread}
        aria-expanded={open}
        aria-label={groupRowAria(group.label, unread, open)}
        {...(summaryShown ? { 'aria-describedby': summaryId } : {})}
        onMouseDown={(event) => { summaryPress.current = !!(event.target as Element).closest('.mail-group-summary'); }}
        onClick={(event) => {
          const fromSummary = summaryPress.current;
          summaryPress.current = false;
          const summary = event.currentTarget.querySelector('.mail-group-summary');
          if (event.detail > 0 && fromSummary && summary && selectingInside(summary)) return;
          toggle();
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); return; }
          if (event.key === 'ArrowRight' && !open) { event.preventDefault(); toggle(); return; }
          if (event.key === 'ArrowLeft' && open) { event.preventDefault(); toggle(); return; }
          moveInGroupedList(event);
        }}
      >
        <span className="mail-group-title">
          <span className="mail-group-twist" aria-hidden="true"><TwistIcon /></span>
          {/* Open, the line has no summary line: the model's words stay one hover away, on the name. */}
          <span className="mail-group-name wn-title" data-testid="mail-group-name" {...(open && group.summaryBy === 'ai' && summary ? { title: summary } : {})}>{group.label}</span>
          {/* A count is of unread mail: a group whose mail was all read shows none, not a 0. */}
          {unread > 0 && <span className="badge badge-count mail-group-pill" data-testid="mail-group-unread">{formatCount(unread)}</span>}
          {/* The senders already are the summary line when there is no subject to show, and a group
              named after its one sender does not say the name twice. */}
          <span className="mail-group-who wn-meta" data-testid="mail-group-senders" title={senders}>{open || summary === senders || sameWords(senders, group.label) ? '' : senders}</span>
          {running ? (
            <span className="mail-group-progress" data-testid="mail-bulk-progress" aria-busy="true">
              {progressLabel(slot!.kind, slot!.phase === 'running' ? slot!.done : null, slot!.total)}
              {slot!.phase === 'running' && (
                <button
                  type="button"
                  className="btn btn-sm mail-text-btn mail-group-stop"
                  data-testid="mail-bulk-stop"
                  onClick={(event) => { event.stopPropagation(); void stopBulk(slotKey(target)); }}
                >
                  Stop
                </button>
              )}
            </span>
          ) : (
            <>
              {!open && <span className="mail-group-time wn-fixed">{formatMailTime(group.newestAt)}</span>}
              <span className="mail-group-tools">
                {unread > 0 && (
                  <button
                    type="button"
                    className="btn btn-icon btn-sm mail-group-icon"
                    data-testid="mail-group-mark"
                    aria-label={markLabel(markable)}
                    title={markTitle}
                    disabled={markBlocked}
                    onClick={(event) => { event.stopPropagation(); mark(); }}
                    onKeyDown={(event) => event.stopPropagation()}
                  >
                    <CheckIcon size={13} />
                  </button>
                )}
                <button
                  ref={moreRef}
                  type="button"
                  className="btn btn-icon btn-sm mail-group-icon"
                  data-testid="mail-group-more"
                  aria-label={`${GROUP_ACTIONS_ARIA}: ${group.label}`}
                  aria-haspopup="menu"
                  aria-expanded={!!menuPoint}
                  onClick={openMenu}
                  onKeyDown={(event) => event.stopPropagation()}
                >
                  {ICON_MORE}
                </button>
              </span>
            </>
          )}
        </span>
        {summaryShown && (
          <span
            id={summaryId}
            className="mail-group-summary wn-title"
            data-testid="mail-group-summary"
            data-by={group.summary?.trim() ? group.summaryBy ?? 'subject' : 'senders'}
            title={group.summaryBy === 'ai' ? `${summary}\nSummary by Walnut` : summary}
          >
            <AgentText text={summary} compact inline unknownSource />
          </span>
        )}
      </div>
      {open && (
        <GroupRows
          group={group}
          rows={rows}
          page={page}
          scope={scope}
          snapshot={snapshot}
          menu={menu}
          accounts={accounts}
          unread={unread}
          markable={markable}
          markBlocked={markBlocked}
          markTitle={markTitle}
          onMark={mark}
          onUnsubscribe={(anchor) => onUnsubscribe(group.id, anchor)}
          unsubBusy={unsubBusy || busy}
        />
      )}
      {menuPoint && (
        <ContextMenu
          point={menuPoint}
          items={items}
          onClose={() => setMenuPoint(null)}
          ariaLabel={`${GROUP_ACTIONS_ARIA}: ${group.label}`}
          testId="mail-group-menu"
          returnFocus={moreRef.current}
        />
      )}
    </div>
  );
}

function GroupRows({
  group, rows, page, scope, snapshot, menu, accounts, unread, markable, markBlocked, markTitle, onMark, onUnsubscribe, unsubBusy,
}: {
  group: MailGroupItem;
  rows: MailMessageDto[];
  page: ReturnType<typeof useGroupPage>;
  scope: MailGroupsScope;
  snapshot: MailSnapshot;
  menu: MailRowMenuHandle;
  accounts: MailAccountDto[] | null;
  unread: number;
  markable: number;
  markBlocked: boolean;
  markTitle: string;
  onMark: () => void;
  onUnsubscribe: (anchor: HTMLElement) => void;
  unsubBusy: boolean;
}) {
  // Every page of an open group, read one after another: the list is short (unread mail only) and the
  // person asked to see all of it. A failed page stops the chain: it reads again by itself while the
  // link is down (`retrying`), and a failure that lasts shows its reason and Retry.
  const more = !!page.nextBefore && page.loaded && !page.olderLoading && !page.error && !page.retrying;
  const skipWarning = usePreviewSkipsWarning();
  useEffect(() => {
    if (more) void loadGroupPage(scope, group.id, '', 'older', true);
  }, [more, rows.length, scope, group.id]);
  // Busy while a page is still on its way, the first or the next older one: the rows grow until then.
  const busy = (!page.loaded && page.loading) || page.olderLoading || more;
  return (
    <div className="mail-group-kids" data-testid="mail-group-kids" aria-busy={busy || undefined}>
      {!page.loaded && page.loading && <LoadingState size="row" title="Loading this group…" />}
      {page.retrying && <LoadingState size="row" title={RETRYING_LINE} testId="mail-load-retrying" />}
      {page.error && (
        <UnavailableState
          size="row"
          title="Couldn't load this group"
          hint={page.error}
          action={{
            label: 'Retry',
            testId: 'mail-group-retry',
            onClick: () => { void loadGroupPage(scope, group.id, '', page.loaded ? 'older' : 'first', true, true); },
          }}
          testId="mail-group-error"
        />
      )}
      {rows.map((message) => (
        <MailRowView
          key={`${message.accountId} ${message.messageId}`}
          kid
          message={message}
          selected={isOpenRow(snapshot, message)}
          openMenu={menu.open}
          menuOpen={menu.openPair === pairKey(message.accountId, message.messageId)}
          refused={snapshot.flagFailed[pairKey(message.accountId, message.messageId)]}
          skipWarning={skipWarning}
          accounts={accounts}
        />
      ))}
      {page.olderLoading && <LoadingState size="row" title="Loading older mail…" testId="mail-group-loading-more" />}
      {/* A group whose mail was all read stays drawn while the pointer is on the list: nothing to
          mark, and with nothing to unsubscribe from either, no footer line at all. */}
      {(unread > 0 || group.unsubscribable > 0) && (
      <p className="mail-group-foot">
        {unread > 0 && (
          <button
            type="button"
            className="btn btn-sm mail-text-btn"
            data-testid="mail-group-foot-mark"
            disabled={markBlocked}
            title={markTitle}
            onClick={onMark}
          >
            {markLabel(markable)}
          </button>
        )}
        {group.unsubscribable > 0 && (
          <button
            type="button"
            className="btn btn-sm mail-text-btn"
            data-testid="mail-group-unsubscribe"
            aria-busy={unsubBusy ? 'true' : undefined}
            disabled={unsubBusy}
            onClick={(event) => onUnsubscribe(event.currentTarget)}
          >
            {UNSUBSCRIBE_ELLIPSIS}
          </button>
        )}
      </p>
      )}
    </div>
  );
}
