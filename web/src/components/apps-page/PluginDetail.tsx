/**
 * One plugin's page on the Apps page, the way a store shows one app: its name, what it
 * does and its switch on top, then the App it adds, its settings (always open here, never
 * expanded inside a list: the plugin's own panels from `walnut.ui.settings`, its sign-in
 * among them, then the form its manifest describes; no plugin has a place in Settings), the plugins that are its parts, where its code comes from
 * (kind, folder, remote, branch), whether it is current, and Remove.
 *
 * A plugin that is a part of another (`slack-mcp` of Slack) has a page too, reached from
 * its parent's Parts, and says whose part it is.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { useLeanCallback } from '@/hooks/useLeanCallback'
import { ICON_CHEVRON_LEFT } from '@/components/common/Icons'
import { useNavigate } from 'react-router-dom'
import type { Config } from '@open-walnut/core'
import { useAppCatalog, useAppPagePins } from '@/apps/hooks'
import { updateAppOnSidebar, updateAppPinned } from '@/apps/store'
import { SettingsGroup, SettingsRow, SettingsTag } from '@/components/settings/SettingsSection'
import { PluginSaveNotices, saveNoticesOf } from '@/components/settings/PluginSaveNotices'
import { EmptyState, LoadingState, UnavailableState } from '@/components/common/EmptyState'
import { SettingsButton } from '@/components/settings/inputs/SettingsButton'
import { ToggleSwitch } from '@/components/settings/inputs/ToggleSwitch'
import { InlineConfirmButton } from '@/components/settings/inputs/InlineConfirmButton'
import { couldntSave } from '@/components/settings/inputs/useOptimisticSetting'
import { PluginIcon, pluginTileTints } from '@/components/settings/PluginIcon'
import { PluginAppFailure } from '@/components/settings/PluginAppFailure'
import { PluginMcpControls } from '@/components/settings/PluginMcpControls'
import { PluginAiControls } from '@/components/settings/PluginAiControls'
import { PluginJobsControls } from '@/components/settings/PluginJobsControls'
import { PluginRunsOnGroup } from './PluginRunsOnGroup'
import { usePluginRunsOnRead } from '@/hooks/usePluginRunsOn'
import { PluginConnectionPanel, CONNECTION_BADGE } from '@/components/settings/PluginConnectionPanel'
import { PluginConfigCards } from '@/components/settings/sections/PluginConfigCards'
import { PluginAlsoNeeds, PluginCascadeConfirm, PluginDependencyNeeds, PluginPendingDependencies, dependencyBusyKey } from '@/components/settings/sections/PluginDependencyRows'
import { BUNDLED_AVAILABLE_TITLE, STORE_OPTIONAL_TITLE } from '@/components/settings/sections/plugin-bundled-actions'
import { firstSentence, needsSetupHelp, rowTags } from '@/components/settings/sections/plugin-row-view'
import { RESTART_PENDING_STATE } from '@/components/settings/plugin-update-types'
import { plainText } from '@/components/settings/plugin-update-view'
import { AppBadge, AppGlyph, SidebarSwitch } from './app-bits'
import { StoreNotices } from './PluginAddFlows'
import { AppPartsGroup, EntryIcon, entryHoldingPlugin, useBuiltinEntries } from './BuiltinAppsGrid'
import { PartsSection, SourceSection, VersionSection } from './plugin-detail-sections'
import { appsOfPlugin, isRemovable, isRunning, originKind, partParents, readsOff, type RegistryRow } from './plugin-store-model'
import type { PluginStore } from './usePluginStore'
import { ExposeGuide } from './ExposeGuide'
import { TaskProviderRulesGroup } from '@/components/settings/sections/TaskProviderRulesGroup'
import { PluginSettingsPanels, usePluginSettingsPanels } from './PluginSettingsPanels'
import { CorePluginPanel, CorePluginSections, hasCorePluginPanel, hasCorePluginSections } from './core-plugin-panels'

export function PluginDetail({ store, pluginId, config, onSave, onBack, onOpen, focusPanel, onConfigureWithAi, askOpen = false }: {
  store: PluginStore
  /** What the server said about the last save of a setting here (PUT /api/config `notices`). */
  /** Opens or closes the chat about this plugin's settings beside the page (absent: the experiment is off). */
  onConfigureWithAi?: () => void
  /** That chat is open now. */
  askOpen?: boolean
  pluginId: string
  /** A panel an old Settings link named (`?panel=`): scrolled to once it shows. */
  focusPanel?: string | null
  config: Config
  /** Answers what the server said about the save (its `notices`), shown beside it on this plugin's page. */
  onSave: (partial: Partial<Config>) => Promise<unknown>
  onBack: () => void
  /** Opens another plugin's page (a part, or the parent of one). */
  onOpen: (pluginId: string) => void
}) {
  const row = store.rows.find((entry) => entry.id === pluginId)
  const back = (
    <button type="button" className="apps-back" onClick={onBack} data-testid="plugin-detail-back">
      {ICON_CHEVRON_LEFT}
      Apps
    </button>
  )
  if (!store.registry) {
    return <div className="apps-detail" data-testid="plugin-detail">{back}<SettingsGroup><LoadingState title="Loading plugin…" /></SettingsGroup></div>
  }
  if (!row) {
    return (
      <div className="apps-detail" data-testid="plugin-detail" data-plugin-id={pluginId}>
        {back}
        <SettingsGroup>
          <UnavailableState title="This plugin is not on this computer" hint="It may have been removed. Everything you can add is under Plugins to add." />
        </SettingsGroup>
      </div>
    )
  }
  // Keyed by plugin: moving to another plugin's page (a part, a dependency) must never carry
  // this one's armed Remove along with it.
  return <PluginDetailBody key={row.id} store={store} row={row} config={config} onSave={onSave} onBack={onBack} onOpen={onOpen} back={back} focusPanel={focusPanel} onConfigureWithAi={onConfigureWithAi} askOpen={askOpen} />
}

function PluginDetailBody({ store, row, config, onSave, onBack, onOpen, back, focusPanel, onConfigureWithAi, askOpen }: {
  onConfigureWithAi?: () => void
  askOpen: boolean
  store: PluginStore
  focusPanel?: string | null
  row: RegistryRow
  config: Config
  /** Answers what the server said about the save (its `notices`), shown beside it on this plugin's page. */
  onSave: (partial: Partial<Config>) => Promise<unknown>
  onBack: () => void
  onOpen: (pluginId: string) => void
  back: ReactNode
}) {
  const navigate = useNavigate()
  const catalog = useAppCatalog()
  // The server's words about this page's last save. This body is keyed by the plugin, so a save that
  // ends after the page moved on lands nowhere (never on another plugin's page).
  const [saveNotices, setSaveNotices] = useState<string[]>([])
  const save = useLeanCallback(async (partial: Partial<Config>) => {
    setSaveNotices(saveNoticesOf(await onSave(partial)))
  }, [onSave])
  // The switch reads the catalogue's own Sidebar list, so it can never disagree with the rail.
  const onSidebar = new Set(catalog.sidebar.map((app) => app.key))
  const pagePins = useAppPagePins()
  const tints = pluginTileTints(store.rows)
  const parentOf = partParents(store.installed)
  const parentId = parentOf.get(row.id)
  const parts = store.installed.filter((other) => parentOf.get(other.id) === row.id)
  const apps = row.installed ? appsOfPlugin(catalog.all, row.id) : []
  // A built-in app whose data and settings are this plugin's (Calendar, Mail): one page for both,
  // its parts in place of the App list.
  const held = entryHoldingPlugin(useBuiltinEntries(), row)
  const restartPending = row.state === RESTART_PENDING_STATE
  const on = isRunning(row)
  // Experiment plugin_backend_on_host: whether the person has it on is one thing, which machine runs
  // it another. A plugin whose backend is placed on another machine is on (a plugin turned off is
  // placed nowhere: backend-placement.ts backendPlaceOf), though this server holds it and reads it
  // "disabled": its switch, its accounts and settings stay; only what must reach that machine rests.
  // The registry row says so too (`heldElsewhere`), so a failed read of where it runs hides nothing.
  const runsOnRead = usePluginRunsOnRead(row.id)
  const runsOn = runsOnRead.view
  const placedElsewhere = !!runsOn?.placedElsewhere || !!row.heldElsewhere
  const userOn = on || placedElsewhere
  const asking = store.cascadeAsk?.target.id === row.id
  const switchOn = asking ? true : (store.pendingToggle[row.id] ?? userOn)
  const failed = row.status === 'failed' || row.status === 'quarantined'
  const needsSetup = row.status === 'needs-config'
  // Placed on another machine, its reason here is only that hold: the Machine group says where it runs.
  const reason = placedElsewhere ? undefined : row.error ?? row.reason
  // A plugin whose App draws its own settings keeps them there, so the form has one home.
  // Falls back to the form here when the App is not registered (its web entry failed).
  const settingsApp = row.settingsIn === 'app' ? apps[0] : undefined
  // The panels the plugin draws itself (`walnut.ui.settings`): registered while its web part runs.
  const panels = usePluginSettingsPanels(row.id)
  // Experiment plugin_backend_on_host: the page's one "Runs on" row is the Machine group's, for
  // its backend and its jobs alike; off (or a server with no such row), the jobs keep their own.
  // Shown once the new row can show something (a view, or a read that keeps failing, which says so).
  const runsOnShown = runsOnRead.status === 'view' || runsOnRead.status === 'failed'
  // The Machine group shows for every installed plugin but one the person turned off: one that cannot
  // run here keeps it too, so the way to another machine (and back) is never hidden.
  const machineGroup = runsOnShown && row.installed && (userOn || !readsOff(row))
  const [jobsLine, setJobsLine] = useState<string | null>(null)
  // The home screen's Remove... opens this page at its Remove row (`?panel=remove`), lit once.
  useEffect(() => {
    if (focusPanel !== 'remove') return
    const el = document.querySelector<HTMLElement>(`[data-testid="plugin-remove-group-${CSS.escape(row.id)}"]`)
    if (!el) return
    el.scrollIntoView?.({ block: 'center' })
    el.classList.add('settings-anchor-flash-strong')
    const t = window.setTimeout(() => el.classList.remove('settings-anchor-flash-strong'), 3100)
    return () => window.clearTimeout(t)
  }, [focusPanel, row.id])
  // A built-in plugin's own section drawn by core code (Mail's routers): shown while the plugin runs,
  // since what it reads is that plugin's.
  const corePanel = row.installed && userOn && hasCorePluginPanel(row.id)
  const ownPanels = row.installed && (panels.length > 0 || corePanel)
  // Groups core code draws for this plugin (Calendar's accounts), shown while it runs.
  const coreSections = row.installed && userOn && hasCorePluginSections(row.id)
  // The manifest's form, unless the App holds it, or the plugin's own panels are all it has.
  const showForm = !settingsApp && (row.configurable || !ownPanels)
  const connection = store.connections[row.id]
  const connectionBadge = connection && connection.state !== 'connected' ? CONNECTION_BADGE[connection.state] : null
  const warning = failed && reason ? firstSentence(reason)
    : needsSetup ? needsSetupHelp(row.missingConfig)
      : row.status !== 'active' && row.status !== 'needs-dependency' && reason ? firstSentence(reason) : ''

  const lead = firstSentence(row.description)
  const tagline = lead && plainText(row.description ?? '').trim().replace(/[.!?]$/, '') !== lead.replace(/[.!?]$/, '') ? lead : ''

  const settings = row.installed && (row.configurable || settingsApp || ownPanels) ? (
    <SettingsGroup heading="Settings" className="apps-detail-group" data-testid={`plugin-settings-${row.id}`}>
      {settingsApp && (
        <SettingsRow
          label={`Its settings are in the ${settingsApp.title} App`}
          control={
            <SettingsButton variant={needsSetup ? 'primary' : 'default'} data-testid={`plugin-open-settings-${row.id}`} onClick={() => navigate(settingsApp.path)}>
              Open {settingsApp.title} settings
            </SettingsButton>
          }
        />
      )}
      {corePanel && <CorePluginPanel pluginId={row.id} />}
      {panels.length > 0 && <PluginSettingsPanels panels={panels} pluginName={row.name} focusPanel={focusPanel} />}
      {showForm && (
        <div className="settings-addons-rows plugin-store-config" data-testid={`plugin-config-${row.id}`}>
          <PluginConfigCards
            config={config}
            onSave={save}
            onlyIds={[row.id]}
            bare
            ownerShownHere={coreSections}
            renderEmpty={(why) => (why === 'loading'
              ? <LoadingState title="Loading settings…" />
              : ownPanels ? null
                : why === 'failed'
                  ? <UnavailableState title="Couldn't load its settings" hint="Reload the page to try again." />
                  : <EmptyState title="Nothing to set up" />)}
          />
        </div>
      )}
      <PluginSaveNotices notices={saveNotices} onClose={() => setSaveNotices([])} />
    </SettingsGroup>
  ) : null

  const about = (
    <SettingsGroup heading="About" className="apps-detail-group" data-testid={`plugin-about-${row.id}`}>
      <div className="apps-about">
        <p>{plainText(row.description ?? '') || (row.builtin ? 'Ships with Walnut.' : 'This plugin has no description.')}</p>
        {(row.adds?.length || row.capabilities?.length) ? (
          <div className="apps-about-adds">
            {(row.adds?.length ? row.adds : row.capabilities ?? []).map((what) => <SettingsTag key={what} tone="neutral">{what}</SettingsTag>)}
          </div>
        ) : null}
        {row.homepage && (
          <div className="apps-about-links">
            {row.homepage && <a className="settings-addons-link" href={row.homepage} target="_blank" rel="noreferrer">Website</a>}
          </div>
        )}
      </div>
    </SettingsGroup>
  )

  const appsSection = held ? <AppPartsGroup entry={held} /> : apps.length > 0 ? (
    <SettingsGroup heading={apps.length === 1 ? 'App' : 'Apps'} className="apps-detail-group" data-testid={`plugin-apps-${row.id}`}>
      {apps.map((app) => {
        const shown = onSidebar.has(app.key)
        return (
          <SettingsRow
            key={app.key}
            data-testid={`apps-app-${app.key}`}
            data-shown={shown}
            className="apps-app-row"
            label={
              <span className="settings-addons-inline">
                <span className="apps-app-glyph" style={{ background: tints.get(row.id) ?? 'var(--fg-muted)' }}><AppGlyph app={app} size={16} /></span>
                <span>{app.title}</span>
                <AppBadge app={app} />
              </span>
            }
            help={shown ? 'On the sidebar' : 'Only in Apps and the Command Palette'}
            control={
              <>
                <span className="apps-app-switch-label">Show on the sidebar</span>
                <SidebarSwitch name={app.title} shown={shown} onChange={(next) => updateAppOnSidebar(app, next)} testId={`apps-app-toggle-${app.key}`} />
                {/* Experiment apps_stay_open: the Apps page's own Pinned list, a way back before the App was ever opened. */}
                {pagePins && (
                  <SettingsButton onClick={() => updateAppPinned(app.key, !pagePins.includes(app.key))} aria-pressed={pagePins.includes(app.key)} data-testid={`apps-app-pin-${app.key}`}>
                    {pagePins.includes(app.key) ? 'Unpin from Apps' : 'Pin on Apps'}
                  </SettingsButton>
                )}
                <SettingsButton variant="primary" onClick={() => navigate(app.path)} data-testid={`apps-app-open-${app.key}`}>Open</SettingsButton>
              </>
            }
          />
        )
      })}
    </SettingsGroup>
  ) : null

  // What it runs and spends, and its account: only while it is on.
  const running = on && (
    <>
      <PluginMcpControls pluginId={row.id} />
      <PluginAiControls pluginId={row.id} />
      <PluginJobsControls pluginId={row.id} {...(runsOnShown ? { runsOnElsewhere: true, onRunsOnLine: setJobsLine } : {})} />
      {connection && <PluginConnectionPanel pluginId={row.id} initial={connection} onReport={store.onConnectionReport} />}
    </>
  )

  // An optional plugin of a source is removed on its own (back to waiting under its source);
  // any other source plugin goes with its whole source.
  const ownRemove = row.source.kind === 'bundled' || row.install === 'optional'
  const removable = isRemovable(row)
  const remove = removable ? (
    <SettingsGroup className="apps-detail-group" data-testid={`plugin-remove-group-${row.id}`}>
      <SettingsRow
        label={`Remove ${row.name}`}
        help={!ownRemove
          ? 'Deletes the files Walnut installed for it. Plugins from the same source go with it.'
          : row.sourceSlug
            ? 'Turns it off and forgets its settings. Its source keeps it, ready to install again.'
            : 'Turns it off and forgets its settings. It stays under Plugins to add.'}
        control={
          <InlineConfirmButton
            disabled={store.busy === (ownRemove ? row.id : row.sourceSlug)}
            aria-label={`Remove ${row.name}`}
            data-testid={`plugin-remove-${row.id}`}
            onConfirm={async () => {
              if (!ownRemove && row.sourceSlug) { if (await store.handleRemove(row.sourceSlug)) onBack() }
              else if (await store.handleBundled(row, 'remove')) onBack()
            }}
          />
        }
      />
    </SettingsGroup>
  ) : null

  const installAction = !row.installed ? (
    <>
      {(row.source.kind === 'bundled' || row.sourceSlug) && (
        <SettingsButton variant="primary" data-testid={`plugin-install-${row.id}`} title={row.sourceSlug ? STORE_OPTIONAL_TITLE : BUNDLED_AVAILABLE_TITLE} busy={store.busy === row.id} busyLabel="Installing..." onClick={() => void store.handleBundled(row, 'install')}>
          Install
        </SettingsButton>
      )}
      {row.source.kind === 'example' && row.source.path && (
        <SettingsButton variant="primary" onClick={() => store.copy(`walnut-plugin link ${row.source.path}`, `example:${row.id}`)} title={`walnut-plugin link ${row.source.path}`}>
          {store.copiedKey === `example:${row.id}` ? 'Copied' : 'Copy link command'}
        </SettingsButton>
      )}
      {(row.source.kind === 'git' || row.source.kind === 'npm') && (
        <>
          <span className="apps-install-consent" data-testid={`plugin-install-consent-${row.id}`}>
            Its code runs inside Walnut with full access to your tasks, notes, credentials and this computer.
          </span>
          <SettingsButton
            variant="primary"
            data-testid={`plugin-install-${row.id}`}
            busy={store.busy === 'add'}
            busyLabel="Installing..."
            onClick={async () => {
              store.setBusy('add')
              store.setError(null)
              try {
                // Anything it needs is asked on this page, where the install was pressed.
                await store.installSource(row.source.kind === 'npm' ? { spec: row.source.spec ?? row.id } : { url: row.source.url ?? '' }, { rowId: row.id })
              } catch (err) {
                store.setError(err instanceof Error ? err.message : String(err))
              } finally {
                store.setBusy(null)
              }
            }}
          >
            Install
          </SettingsButton>
        </>
      )}
    </>
  ) : null

  return (
    <div className="apps-detail" data-testid="plugin-detail" data-plugin-id={row.id}>
      {back}
      <StoreNotices store={store} />
      <header className="apps-detail-head plugin-store-row" data-testid={`plugin-row-${row.id}`} data-plugin-status={row.status}>
        {held ? <EntryIcon entry={held} size={72} /> : <PluginIcon name={row.name} iconUrl={row.iconUrl} tint={tints.get(row.id) ?? 'var(--fg-muted)'} size="xl" />}
        <div className="apps-detail-title">
          {parentId && (
            <button type="button" className="apps-detail-parent" onClick={() => onOpen(parentId)} data-testid="plugin-detail-parent">
              Part of {store.nameOf(parentId)}
            </button>
          )}
          <h1 className="page-title">{row.name}</h1>
          {/* A tagline only when the description says more than its first sentence (About has it all). */}
          {tagline && <p className="page-subtitle apps-detail-line">{tagline}</p>}
          <div className="apps-detail-actions">
            {row.installed && (row.toggleable ? (
              <label className="apps-onoff">
                <span>{switchOn ? 'On' : 'Off'}</span>
                <ToggleSwitch
                  id={`plugin-toggle-${row.id}`}
                  checked={switchOn}
                  busy={asking || row.id in store.pendingToggle}
                  aria-label={`Turn ${row.name} ${switchOn ? 'off' : 'on'}`}
                  onChange={(next) => void store.handleToggle(row, next)}
                />
              </label>
            ) : null)}
            {held
              ? (!held.pluginOff || placedElsewhere) && <SettingsButton variant="primary" onClick={() => navigate(held.openPath)} data-testid={`apps-builtin-open-${held.id}`}>Open</SettingsButton>
              : apps[0] && <SettingsButton variant="primary" onClick={() => navigate(apps[0].path)} data-testid={`plugin-open-app-${row.id}`}>Open App</SettingsButton>}
            {/* Only a plugin that runs, or waits for its settings, has settings an AI can change. */}
            {row.installed && (userOn || needsSetup) && onConfigureWithAi && (
              <SettingsButton onClick={onConfigureWithAi} aria-pressed={askOpen} data-testid={`plugin-configure-ai-${row.id}`} title={`Tell Walnut what to change in ${row.name}'s settings`}>
                Configure with AI
              </SettingsButton>
            )}
            {failed && (
              <SettingsButton
                data-testid={`plugin-try-again-${row.id}`}
                busy={store.busy === row.id}
                busyLabel="Trying..."
                onClick={() => (row.status === 'quarantined' ? void store.handleClearQuarantine(row) : void store.handleToggle(row, true))}
              >
                Try again
              </SettingsButton>
            )}
            {installAction}
            {rowTags({ status: row.status, restartPending }).map((tag) => <SettingsTag key={tag.text} tone={tag.tone}>{tag.text}</SettingsTag>)}
            {connectionBadge && <span data-testid={`plugin-row-connection-${row.id}`}><SettingsTag tone={connectionBadge.tone}>{connectionBadge.label}</SettingsTag></span>}
            <SettingsTag tone="neutral">{originKind(row)}</SettingsTag>
            {row.version && <span className="settings-addons-muted plugin-store-version">v{row.version}</span>}
          </div>
          {warning && <p className="apps-detail-warning" title={failed && reason ? plainText(reason) : undefined}>{warning}</p>}
          {store.toggleError[row.id] && <p className="apps-detail-warning" role="alert">{couldntSave(store.toggleError[row.id])}</p>}
          {!row.installed && row.dependencyPlan?.length ? (
            <p className="page-subtitle apps-detail-line"><PluginAlsoNeeds rowId={row.id} plan={row.dependencyPlan} blockedBy={row.blockedBy} nameFor={store.nameOf} /></p>
          ) : null}
        </div>
      </header>
      {row.installed && !readsOff(row) && <ExposeGuide pluginIds={[row.id]} />}

      {(asking && store.cascadeAsk) || row.status === 'needs-dependency' || store.pending?.rowId === row.id ? (
        <SettingsGroup className="apps-detail-group">
          {asking && store.cascadeAsk && (
            <PluginCascadeConfirm
              name={row.name}
              dependents={store.cascadeAsk.dependents.map(store.nameOf).sort((a, b) => a.localeCompare(b))}
              busy={store.busy === row.id}
              onConfirm={() => void store.handleToggle(row, false, { cascade: true })}
              onCancel={() => store.setCascadeAsk(null)}
            />
          )}
          {row.status === 'needs-dependency' && (
            <PluginDependencyNeeds
              rowId={row.id}
              missing={row.missingDependencies}
              plan={row.dependencyPlan}
              busyKey={store.busy}
              copiedKey={store.copiedKey}
              nameFor={store.nameOf}
              // "Install..." ASKS: it opens the consent rows for this source instead of cloning on one click.
              onInstall={(item) => {
                if (item.source?.kind === 'bundled' || item.sourceSlug) {
                  void store.handleBundled({ id: item.id, name: store.nameOf(item.id) }, 'install', dependencyBusyKey(row.id, item.id))
                } else if (row.sourceSlug) {
                  store.setError(null)
                  store.setNotice(null)
                  store.setPending({ slug: row.sourceSlug, plan: row.dependencyPlan ?? [], rowId: row.id })
                } else {
                  onOpen(item.id)
                }
              }}
              onTurnOn={(item) => void store.handleToggle({ id: item.id, name: store.nameOf(item.id) }, true, { busyKey: dependencyBusyKey(row.id, item.id) })}
              onCopy={store.copy}
            />
          )}
          {store.pending?.rowId === row.id && (
            <PluginPendingDependencies
              plan={store.pending.plan}
              busy={store.busy === `pending:${store.pending.slug}`}
              nameFor={store.nameOf}
              onInstall={() => void store.installDependencies(store.pending!.slug, `pending:${store.pending!.slug}`)}
              onDismiss={() => store.setPending(null)}
            />
          )}
        </SettingsGroup>
      ) : null}

      {/* Each holds a few rows or nothing at all; an empty box hides itself (apps-page.css). */}
      <div className="settings-group apps-detail-group apps-detail-box"><PluginAppFailure pluginId={row.id} /></div>
      {/* A plugin that cannot start until it is set up leads with what it needs. */}
      {needsSetup && settings}
      {/* An app's parts lead its page; a plugin's own Apps follow what it is. */}
      {held && appsSection}
      {machineGroup && <PluginRunsOnGroup pluginId={row.id} pluginName={row.name} jobsLine={jobsLine} />}
      {coreSections && <CorePluginSections pluginId={row.id} />}
      {about}
      {!held && appsSection}
      {!needsSetup && settings}
      {/* Only a loaded plugin that syncs tasks shows it (the group asks the provider list). */}
      <TaskProviderRulesGroup pluginId={row.id} className="apps-detail-group" />
      {running && <div className="settings-group apps-detail-group apps-detail-box" data-testid={`plugin-running-${row.id}`}>{running}</div>}
      <PartsSection store={store} row={row} parts={parts} tints={tints} onOpen={onOpen} />
      <SourceSection store={store} row={row} />
      {row.installed && <VersionSection store={store} row={row} />}
      {remove}
    </div>
  )
}
