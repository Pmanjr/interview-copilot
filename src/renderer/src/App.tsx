import { type ReactNode, useEffect, useState } from 'react'
import { capture } from './audio'
import { HistoryTab } from './HistoryTab'
import { SessionTab } from './SessionTab'
import { SettingsTab } from './SettingsTab'
import { useApp } from './store'
import { StatusPills } from './ui'

type Tab = 'session' | 'settings' | 'history'

export function App(): ReactNode {
  const app = useApp()
  const { settings, session } = app
  const [tab, setTab] = useState<Tab>(app.key.hasKey ? 'session' : 'settings')
  const [saved, setSaved] = useState<string | null>(null)

  // Audio capture follows the session and the two source toggles.
  useEffect(() => {
    void capture.sync({
      system: session.active && settings.systemAudio,
      mic: session.active && settings.mic
    })
  }, [session.active, settings.systemAudio, settings.mic])

  const start = async (): Promise<void> => {
    setSaved(null)
    await window.api.startSession()
    setTab('session')
  }
  const end = async (): Promise<void> => {
    const res = await window.api.endSession()
    setSaved(res.saved ?? null)
  }

  return (
    <div className="app">
      <header className="topbar">
        <h1>Interview Copilot</h1>
        <nav>
          {(['session', 'settings', 'history'] as const).map((t) => (
            <button key={t} className={tab === t ? 'tab on' : 'tab'} onClick={() => setTab(t)}>
              {t === 'session' ? 'Session' : t === 'settings' ? 'Settings' : 'History'}
            </button>
          ))}
        </nav>
        <StatusPills status={app.status} />
        <button className="ghost" onClick={() => void window.api.toggleOverlay()}>
          Overlay
        </button>
        {session.active ? (
          <button className="danger" onClick={() => void end()}>
            End session
          </button>
        ) : (
          <button className="primary" onClick={() => void start()}>
            Start session
          </button>
        )}
      </header>

      {!app.key.hasKey && tab !== 'settings' && (
        <div className="banner warn">
          No API key yet. Transcription works without it, answers don't.{' '}
          <button className="link" onClick={() => setTab('settings')}>
            Add it in Settings
          </button>
        </div>
      )}
      {saved && (
        <div className="banner ok">
          Session saved to {saved}{' '}
          <button className="link" onClick={() => setTab('history')}>
            View history
          </button>
        </div>
      )}

      <main>
        {tab === 'session' && <SessionTab />}
        {tab === 'settings' && <SettingsTab />}
        {tab === 'history' && <HistoryTab />}
      </main>
    </div>
  )
}
