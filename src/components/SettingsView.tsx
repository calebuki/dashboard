import { useEffect, useState, type ReactNode } from 'react'
import { CircleAlert, RefreshCw } from 'lucide-react'
import { OtpInput, type OtpStatus } from '@/components/ui/otp-input'
import type {
  BrainAiProvider,
  BrainConfig,
  BrainVaultStatus,
  DashboardSettings,
  MarketsConfigPatch,
  MarketsRefreshInterval,
  MarketsStatus,
  SyncStatus,
  ThemePreference
} from '../types'
import { Segmented, Switch } from './primitives'
import { SyncState } from './TitleBar'

const DEFAULT_MODEL_HINTS: Record<Exclude<BrainAiProvider, 'cli'>, string> = {
  gemini: 'gemini-2.5-flash',
  openai: 'gpt-4.1-mini',
  anthropic: 'claude-sonnet-4-5'
}

export function SettingsView({
  settings,
  sync,
  brain,
  companionOpen,
  markets,
  marketsOpen,
  onSync,
  onSettings,
  onPickBrainVault,
  onBrainConfig,
  onToggleCompanion,
  onMarketsConfig,
  onToggleMarkets,
  onConnectRobinhood,
  onDisconnectRobinhood,
  onTheme
}: {
  settings: DashboardSettings
  sync: SyncStatus
  brain: BrainVaultStatus | null
  companionOpen: boolean
  markets: MarketsStatus | null
  marketsOpen: boolean
  onSync: (s: SyncStatus) => void
  onSettings: (p: Partial<DashboardSettings>) => void
  onPickBrainVault: () => void
  onBrainConfig: (patch: Partial<BrainConfig>) => void
  onToggleCompanion: () => void
  onMarketsConfig: (patch: MarketsConfigPatch) => void
  onToggleMarkets: () => void
  onConnectRobinhood: () => void
  onDisconnectRobinhood: () => void
  onTheme: (theme: ThemePreference, origin?: { x: number; y: number }) => void
}) {
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [modelDraft, setModelDraft] = useState(brain?.aiModel ?? '')
  const [cliDraft, setCliDraft] = useState(brain?.aiCliCommand ?? '')
  const [snapClientDraft, setSnapClientDraft] = useState(markets?.snapTradeClientId ?? '')
  const [snapKeyDraft, setSnapKeyDraft] = useState('')

  useEffect(() => {
    setModelDraft(brain?.aiModel ?? '')
    setCliDraft(brain?.aiCliCommand ?? '')
  }, [brain?.aiModel, brain?.aiCliCommand])

  useEffect(() => {
    setSnapClientDraft(markets?.snapTradeClientId ?? '')
  }, [markets?.snapTradeClientId])

  const provider: BrainAiProvider = brain?.aiProvider ?? 'gemini'
  const mac = window.dashboard.platform === 'darwin'
  const mod = mac ? '⌘' : 'Ctrl'
  const shift = mac ? '⇧' : 'Shift'
  const enter = mac ? '↵' : 'Enter'
  const opacity = settings.opacity

  return (
    <section className="view settings-view">
      <header className="view-head">
        <h1>Settings</h1>
      </header>

      <Group label="Appearance">
        <Row title="Theme">
          <Segmented<ThemePreference>
            size="sm"
            label="Theme"
            value={settings.theme}
            onChange={(theme, event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              onTheme(theme, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
            }}
            options={[
              { value: 'system', label: 'System' },
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' }
            ]}
          />
        </Row>
        <Row title="Window opacity" detail={`${Math.round(opacity * 100)}%`}>
          <input
            type="range"
            className="range"
            aria-label="Window opacity"
            min="40"
            max="100"
            value={Math.round(opacity * 100)}
            style={{ '--value': `${((opacity * 100 - 40) / 60) * 100}%` } as React.CSSProperties}
            onChange={(event) => {
              const value = +event.target.value / 100
              onSettings({ opacity: value })
              void window.dashboard.setOpacity(value)
            }}
          />
        </Row>
      </Group>

      <Group label="Window">
        <Row title="Keep on top" detail="Stay above other windows">
          <Switch
            label="Keep on top"
            checked={settings.alwaysOnTop}
            onChange={(value) => {
              onSettings({ alwaysOnTop: value })
              void window.dashboard.setAlwaysOnTop(value)
            }}
          />
        </Row>
        <Row title="Open at login" detail={`Start when you sign in to ${mac ? 'your Mac' : 'Windows'}`}>
          <Switch
            label="Open at login"
            checked={settings.launchAtLogin}
            onChange={(value) => {
              onSettings({ launchAtLogin: value })
              void window.dashboard.setLaunchAtLogin(value)
            }}
          />
        </Row>
        <Row title="Notifications" detail="Reminders, due dates and timers">
          <Switch
            label="Notifications"
            checked={settings.notifications}
            onChange={(value) => onSettings({ notifications: value })}
          />
        </Row>
      </Group>

      <Group label="Sync">
        <SyncCard status={sync} onStatus={onSync} />
      </Group>

      <Group label="Brain2">
        <Row
          title="Obsidian vault"
          detail={
            brain?.exists
              ? brain.vaultPath
              : brain?.vaultPath
                ? `Missing: ${brain.vaultPath}`
                : 'Choose a local vault folder'
          }
        >
          <button type="button" className="soft-button sm" onClick={onPickBrainVault}>
            Choose
          </button>
        </Row>
        <Row
          title="Sync weekly tasks"
          detail={`Write completed tasks to ${brain?.weeklyLogFile ?? '05_Logs/Weekly'}`}
        >
          <Switch
            label="Sync weekly tasks"
            checked={brain?.syncWeeklyTasks ?? true}
            onChange={(value) => onBrainConfig({ syncWeeklyTasks: value })}
          />
        </Row>
        <Row title="Briefing panel" detail="Docked AI overview beside Dashboard">
          <button type="button" className="soft-button sm" onClick={onToggleCompanion}>
            {companionOpen ? 'Close' : 'Open'}
          </button>
        </Row>
        <Row title="Briefing engine" detail="Used when clicking Refresh in the briefing panel">
          <Segmented<BrainAiProvider>
            size="sm"
            label="Briefing engine"
            value={provider}
            onChange={(value) => onBrainConfig({ aiProvider: value })}
            options={[
              { value: 'gemini', label: 'Gemini' },
              { value: 'openai', label: 'OpenAI' },
              { value: 'anthropic', label: 'Claude' },
              { value: 'cli', label: 'CLI' }
            ]}
          />
        </Row>
        {provider === 'cli' ? (
          <Row title="CLI command" detail="Reads briefing prompt from stdin in your Brain2 vault">
            <form
              className="brain-inline-form"
              onSubmit={(event) => {
                event.preventDefault()
                onBrainConfig({ aiCliCommand: cliDraft.trim() })
              }}
            >
              <input
                className="field-input sm"
                value={cliDraft}
                onChange={(event) => setCliDraft(event.target.value)}
                onBlur={() => {
                  if (cliDraft.trim() !== (brain?.aiCliCommand ?? '')) {
                    onBrainConfig({ aiCliCommand: cliDraft.trim() })
                  }
                }}
                placeholder="e.g. claude -p"
                aria-label="CLI command"
              />
            </form>
          </Row>
        ) : (
          <>
            <Row
              title="API key"
              detail={
                brain?.hasApiKey
                  ? 'Saved encrypted on this computer (never synced)'
                  : 'Stored encrypted on this computer only'
              }
            >
              <form
                className="brain-inline-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  if (!apiKeyDraft.trim()) return
                  onBrainConfig({ aiApiKey: apiKeyDraft.trim() })
                  setApiKeyDraft('')
                }}
              >
                <input
                  type="password"
                  className="field-input sm"
                  value={apiKeyDraft}
                  onChange={(event) => setApiKeyDraft(event.target.value)}
                  placeholder={brain?.hasApiKey ? '•••••••• (saved)' : `Paste ${provider} key`}
                  aria-label="API key"
                />
                {apiKeyDraft.trim() ? (
                  <button type="submit" className="soft-button sm">
                    Save
                  </button>
                ) : (
                  brain?.hasApiKey && (
                    <button
                      type="button"
                      className="ghost-button sm"
                      onClick={() => onBrainConfig({ aiApiKey: '' })}
                    >
                      Clear
                    </button>
                  )
                )}
              </form>
            </Row>
            <Row title="Model override" detail={`Default: ${DEFAULT_MODEL_HINTS[provider]}`}>
              <input
                className="field-input sm"
                value={modelDraft}
                onChange={(event) => setModelDraft(event.target.value)}
                onBlur={() => {
                  if (modelDraft.trim() !== (brain?.aiModel ?? '')) {
                    onBrainConfig({ aiModel: modelDraft.trim() })
                  }
                }}
                placeholder={DEFAULT_MODEL_HINTS[provider]}
                aria-label="Model override"
              />
            </Row>
          </>
        )}
      </Group>

      <Group label="Markets">
        <Row title="Markets & Portfolio" detail="Detachable sidebar for Robinhood and watchlist">
          <button type="button" className="soft-button sm" onClick={onToggleMarkets}>
            {marketsOpen ? 'Close' : 'Open'}
          </button>
        </Row>
        <Row title="Refresh cadence" detail="How often quotes update while the market is open">
          <Segmented<MarketsRefreshInterval>
            size="sm"
            label="Refresh cadence"
            value={markets?.refreshSeconds ?? 60}
            onChange={(value) => onMarketsConfig({ refreshSeconds: value })}
            options={[
              { value: 0, label: 'Manual' },
              { value: 30, label: '30s' },
              { value: 60, label: '1m' },
              { value: 300, label: '5m' }
            ]}
          />
        </Row>
        <Row title="Hide during focus timer" detail="Keep prices out of sight while a timer runs">
          <Switch
            label="Hide during focus timer"
            checked={markets?.hideDuringFocus ?? false}
            onChange={(value) => onMarketsConfig({ hideDuringFocus: value })}
          />
        </Row>
        <Row title="Show market benchmarks" detail="Pin SPY, QQQ, and BTC at the top">
          <Switch
            label="Show market benchmarks"
            checked={markets?.showBenchmarks ?? true}
            onChange={(value) => onMarketsConfig({ showBenchmarks: value })}
          />
        </Row>
        <Row title="SnapTrade Client ID" detail="Free personal key from dashboard.snaptrade.com">
          <input
            className="field-input sm"
            value={snapClientDraft}
            onChange={(event) => setSnapClientDraft(event.target.value)}
            onBlur={() => {
              if (snapClientDraft.trim() !== (markets?.snapTradeClientId ?? '')) {
                onMarketsConfig({ snapTradeClientId: snapClientDraft.trim() })
              }
            }}
            placeholder="Client ID"
            aria-label="SnapTrade Client ID"
          />
        </Row>
        <Row
          title="SnapTrade Consumer Key"
          detail={
            markets?.configuredSnapTrade
              ? 'Saved encrypted on this computer (never synced)'
              : 'Stored encrypted on this computer only'
          }
        >
          <form
            className="brain-inline-form"
            onSubmit={(event) => {
              event.preventDefault()
              if (!snapKeyDraft.trim()) return
              onMarketsConfig({ snapTradeConsumerKey: snapKeyDraft.trim() })
              setSnapKeyDraft('')
            }}
          >
            <input
              type="password"
              className="field-input sm"
              value={snapKeyDraft}
              onChange={(event) => setSnapKeyDraft(event.target.value)}
              placeholder={markets?.configuredSnapTrade ? '•••••••• (saved)' : 'Consumer Key'}
              aria-label="SnapTrade Consumer Key"
            />
            {snapKeyDraft.trim() ? (
              <button type="submit" className="soft-button sm">
                Save
              </button>
            ) : (
              markets?.configuredSnapTrade && (
                <button
                  type="button"
                  className="ghost-button sm"
                  onClick={() => onMarketsConfig({ snapTradeConsumerKey: '' })}
                >
                  Clear
                </button>
              )
            )}
          </form>
        </Row>
        <Row
          title="Robinhood account"
          detail={
            markets?.connectedRobinhood
              ? 'Read-only connection active'
              : markets?.configuredSnapTrade
                ? 'Keys saved — click Sync to pull Robinhood balances'
                : 'Uses SnapTrade Personal API (read-only)'
          }
        >
          <div className="brain-inline-form">
            <button type="button" className="soft-button sm" onClick={onConnectRobinhood}>
              {markets?.configuredSnapTrade ? 'Sync' : 'Connect'}
            </button>
            {markets?.configuredSnapTrade && (
              <button type="button" className="ghost-button sm" onClick={onDisconnectRobinhood}>
                Disconnect
              </button>
            )}
          </div>
        </Row>
      </Group>

      <Group label="Shortcuts">
        <div className="shortcuts">
          <dl>
            <dt>
              <kbd>{mod}</kbd>
              <kbd>{shift}</kbd>
              <kbd>Space</kbd>
            </dt>
            <dd>Show or hide Dashboard</dd>
            <dt>
              <kbd>N</kbd>
            </dt>
            <dd>New task (new note on Notes)</dd>
            <dt>
              <kbd>B</kbd>
            </dt>
            <dd>Capture to Brain2</dd>
            <dt>
              <kbd>{shift}</kbd>
              <kbd>B</kbd>
            </dt>
            <dd>Toggle AI briefing panel</dd>
            <dt>
              <kbd>{shift}</kbd>
              <kbd>M</kbd>
            </dt>
            <dd>Toggle Markets & Portfolio</dd>
            <dt>
              <kbd>/</kbd>
            </dt>
            <dd>Jump to the task box</dd>
            <dt>
              <kbd>1</kbd>–<kbd>5</kbd>
            </dt>
            <dd>Switch tabs</dd>
            <dt>
              <kbd>{shift}</kbd>
              <kbd>{enter}</kbd>
            </dt>
            <dd>Add with more options</dd>
            <dt>
              <kbd>{mod}</kbd>
              <kbd>Z</kbd>
            </dt>
            <dd>Undo delete</dd>
          </dl>
        </div>
      </Group>
    </section>
  )
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  const id = `settings-${label.toLowerCase()}`
  return (
    <section className="settings-group" aria-labelledby={id}>
      <h2 className="section-title" id={id}>
        {label}
      </h2>
      <div className="settings-list">{children}</div>
    </section>
  )
}

function Row({ title, detail, children }: { title: string; detail?: string; children: ReactNode }) {
  return (
    <div className="setting-row">
      <p>
        <strong>{title}</strong>
        {detail && <small>{detail}</small>}
      </p>
      {children}
    </div>
  )
}

function SyncCard({ status, onStatus }: { status: SyncStatus; onStatus: (s: SyncStatus) => void }) {
  const [email, setEmail] = useState(status.email ?? '')
  const [code, setCode] = useState('')
  const [otp, setOtp] = useState<OtpStatus>('idle')
  const send = () => void window.dashboard.requestSyncCode(email).then(onStatus)
  const verify = (value = code) =>
    value.length === 6 &&
    void window.dashboard.verifySyncCode(email, value).then((next) => {
      setOtp(next.signedIn ? 'success' : 'error')
      onStatus(next)
    })
  return (
    <div className="sync-card">
      <div className="setting-row">
        <p>
          <strong>{status.signedIn ? 'Signed in' : 'Sync between computers'}</strong>
          <small>
            {status.signedIn ? (status.email ?? 'Connected') : 'Sign in with the same email on each computer.'}
          </small>
        </p>
        {status.signedIn && <SyncState status={status} />}
      </div>
      {!status.configured && (
        <div className="sync-message">
          <CircleAlert size={16} />
          <p>Sync isn't set up in this build.</p>
        </div>
      )}
      {status.configured && !status.signedIn && status.phase !== 'code-sent' && (
        <form
          className="email-entry"
          onSubmit={(event) => {
            event.preventDefault()
            send()
          }}
        >
          <input
            className="field-input"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="Email"
            aria-label="Email"
          />
          <button type="submit" className="primary-button">
            Send code
          </button>
        </form>
      )}
      {status.phase === 'code-sent' && (
        <div className="otp-panel">
          <p>{status.message}</p>
          <OtpInput value={code} onChange={setCode} onComplete={verify} status={otp} autoFocus />
        </div>
      )}
      {status.signedIn && (
        <div className="sync-actions">
          <span>{status.message ?? 'Up to date'}</span>
          <button type="button" className="soft-button sm" onClick={() => void window.dashboard.syncNow().then(onStatus)}>
            <RefreshCw size={15} /> Sync now
          </button>
          <button
            type="button"
            className="ghost-button sm"
            onClick={() => void window.dashboard.signOutSync().then(onStatus)}
          >
            Sign out
          </button>
        </div>
      )}
      {status.phase === 'error' && <div className="sync-error">{status.message}</div>}
    </div>
  )
}
