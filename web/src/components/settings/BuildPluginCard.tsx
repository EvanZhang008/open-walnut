/**
 * "Build a plugin": the ONE simple way in: describe it, click, and an AI
 * session starts building it. No terminal, no copied commands: the session
 * runs `plugin-cli new --dev` itself, and the watcher links the plugin into
 * this running Walnut so it appears live while the session works.
 *
 * Shared by the Plugins section (Settings) and /plugins/new. The manual path
 * stays one line below (the command itself), per the house rule that every
 * AI flow keeps a direct manual route. On a replica answering without the Mac
 * the action hides: the build is the Mac's work, so "Build it" there would mint
 * a task plus a session that can never run.
 */
import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { quickStartSession } from '@/api/sessions'
import { fetchInstallDir } from '@/api/config'
import { useIsReplicaServer } from '@/hooks/useServerRole'
import { openSessionOnHome } from '@/utils/open-session'
import { SettingsGroup, SettingsRow } from './SettingsSection'
import { SettingsButton } from './inputs/SettingsButton'
import { BUILD_CWD, buildPrompt, PLUGIN_CREATE_COMMAND } from './build-plugin-prompt'
import { MicField, type BoxMicHandle } from '@/components/common/BoxMic'
import { useSendAfterDictation, dictationWaitProps } from '@/hooks/useSendAfterDictation'
import { useDraft } from '@/hooks/useDraft'
import { draftKey } from '@/utils/drafts'
import '@/styles/settings-sections-addons.css'
import '@/styles/settings-mic.css'

export { PLUGIN_CREATE_COMMAND }

export function BuildPluginCard({ showGuideLink = true, showManual = true }: {
  showGuideLink?: boolean
  showManual?: boolean
} = {}) {
  const navigate = useNavigate()
  // The description typed and not built yet survives leaving the page; a started session ends it.
  const draft = useDraft(draftKey('build-plugin', 'new'))
  const { text: request, setText: setRequest } = draft
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // A replica answering without the Mac has no build to start here.
  const replica = useIsReplicaServer()
  const requestRef = useRef<HTMLInputElement | null>(null)
  const mic = useRef<BoxMicHandle | null>(null)

  const start = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    const sentKey = draft.key
    try {
      const installDir = await fetchInstallDir()
      const result = await quickStartSession({
        cwd: BUILD_CWD,
        createCwd: true,
        project: 'Walnut Plugins',
        message: buildPrompt(request, installDir),
      })
      draft.clear(sentKey)
      mic.current?.clear()
      // Land on the session column so the user watches it build.
      if (result.sessionId) openSessionOnHome(result.sessionId, navigate)
      else navigate('/')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  // Build it (or Enter) while the mic records waits for the final words, then starts.
  const gate = useSendAfterDictation([mic], () => void start())

  const manual = showManual ? (
    <span className="build-plugin-manual">
      To do it yourself, run <code>{PLUGIN_CREATE_COMMAND}</code> in a clone of open-walnut
      {showGuideLink && (
        <>
          , or read the{' '}
          <button type="button" className="btn btn-link btn-link-inline" data-testid="build-plugin-guide" onClick={() => navigate('/plugins/new')}>
            step-by-step guide
          </button>
        </>
      )}.
    </span>
  ) : undefined

  return (
    <SettingsGroup heading="Build a plugin" footer={manual} data-testid="build-plugin-card" className="build-plugin-card">
      <SettingsRow
        label="Describe it"
        htmlFor="build-plugin-request"
        wide
        className="settings-row-stacked"
        help={replica
          ? 'Building needs the Mac console; this replica can only browse.'
          : 'An AI session builds it, and it appears in your sidebar as it takes shape.'}
        error={error ?? undefined}
        control={replica ? undefined : (
          <span className="settings-addons-inline build-plugin-form">
            <MicField
              inline
              fieldClassName="settings-mic-field"
              boxRef={requestRef}
              text={request}
              setText={setRequest}
              handleRef={mic}
              disabled={busy}
            >
              <input
                ref={requestRef}
                id="build-plugin-request"
                type="text"
                data-draft-key={draft.key ?? undefined}
                className="settings-input settings-input--long"
                value={request}
                onChange={(e) => setRequest(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); gate.send() } }}
                placeholder="What should it do? For example a Pomodoro timer"
                data-testid="build-plugin-request"
              />
            </MicField>
            <SettingsButton
              variant="primary"
              busy={busy}
              busyLabel="Starting..."
              onClick={gate.send}
              data-testid="build-plugin-start"
              {...dictationWaitProps(gate)}
            >
              Build it
            </SettingsButton>
          </span>
        )}
      />
    </SettingsGroup>
  )
}
