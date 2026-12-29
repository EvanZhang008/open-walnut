import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom'
import { LoadingState } from '@/components/common/EmptyState'
import { PluginBoundary } from '@/components/common/PluginBoundary'
import { PluginAppPage } from '@/pages/PluginAppPage'
import { PluginBounds } from '@/plugins/PluginBounds'
import { useWebPluginRuntime } from '@/plugins/hooks'
import { isForAnotherSpace } from '@/plugins/generation'
import { isPlaceOfAnotherSpace } from '@/focus-spaces/useFocusAppPlace'
import { focusIdOf } from '@/focus-spaces/app-space'
import { useAppKeyPrefix } from '@/focus-spaces/useFocusApps'
import { useFocusSnapshot } from '@/focus-spaces/focus-store'
import { useAppCatalog } from './hooks'
import { appNavigateTarget, type RegisteredApp } from './registry'

/**
 * A built-in app's page, drawn the same in the console (App.tsx, one route per core app) and in
 * an app's own window (popout/PopoutAppView.tsx). Its navigation is the router's it is drawn in.
 */
export function CoreAppView({ app }: { app: RegisteredApp }) {
  const location = useLocation()
  const navigate = useNavigate()
  const CoreApp = app.component
  const focusId = focusIdOf(app)
  const focusPrefix = useAppKeyPrefix(focusId)
  const focusKnown = useFocusSnapshot().loaded
  if (!CoreApp) return null
  // Whose state this page shows is not known yet: Main's would flash by in a space.
  if (focusId && !focusKnown) return <LoadingState size="pane" title={`Loading ${app.title}…`} />
  if (isPlaceOfAnotherSpace(location, focusId, focusPrefix)) return null
  return (
    <CoreApp
      basePath={app.path}
      subpath=""
      search={location.search}
      navigate={(target, options) => navigate(target, options)}
    />
  )
}

export function AppHostPage() {
  const params = useParams<{ appId: string; '*': string }>()
  const location = useLocation()
  const navigate = useNavigate()
  const catalog = useAppCatalog()
  const runtime = useWebPluginRuntime()
  const app = params.appId ? catalog.findByRouteId(params.appId) : undefined
  // Draws again as the person enters or leaves a focus space the app starts fresh in.
  const focusPrefix = useAppKeyPrefix(app?.pluginId ?? null)

  if (!app) {
    // Words beside the spinner: a first visit can wait a while for the Apps to load.
    if (!runtime.ready || runtime.loading || catalog.loadingWebviews) {
      return (
        <div className="plugin-app-page" data-testid="plugin-app-page">
          <LoadingState size="pane" title="Loading apps…" />
        </div>
      )
    }
    // A bookmark to a disabled or uninstalled App must SAY so. Bouncing to Home
    // silently is the dead-end answer this repo keeps banning: the user is left
    // wondering whether they mistyped, whether the App broke, or whether Walnut
    // did. PluginAppPage owns that card already, for the legacy Webview case.
    return <PluginAppPage />
  }
  if (app.kind === 'webview') return <PluginAppPage />
  if (app.kind !== 'native' || !app.component || !app.pluginId) return <Navigate to="/" replace />

  // The one running is for another space and is being activated for this one, or the page still
  // shows its place there: it goes at once, so neither space keeps the other's place as its own.
  if (isForAnotherSpace(app.pluginId) || isPlaceOfAnotherSpace(location, app.pluginId, focusPrefix)) {
    return (
      <div className="plugin-app-page" data-testid="plugin-app-page">
        <LoadingState size="pane" title={`Loading ${app.title}…`} />
      </div>
    )
  }

  const AppComponent = app.component
  const subpath = params['*'] ? `/${params['*']}` : ''
  return (
    <PluginBoundary
      pluginId={app.pluginId}
      pluginName={app.pluginName ?? app.title}
      resetKey={app.generation}
    >
      <PluginBounds
        className="plugin-native-app"
        data-testid="app-host-native"
        data-app-key={app.key}
        data-plugin-id={app.pluginId}
      >
        <AppComponent
          basePath={app.path}
          subpath={subpath}
          search={location.search}
          navigate={(target, options) => navigate(appNavigateTarget(app.path, target), options)}
        />
      </PluginBounds>
    </PluginBoundary>
  )
}
