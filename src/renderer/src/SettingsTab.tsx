import { type KeyboardEvent, type ReactNode, useState } from 'react'
import { HOTKEY_ACTIONS, HOTKEY_LABELS, type HotkeyAction, LANGUAGES, WHISPER_MODELS } from '@shared/types'
import { useApp } from './store'

function ApiKeySection(): ReactNode {
  const { key } = useApp()
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)

  const save = async (): Promise<void> => {
    setError(null)
    const res = await window.api.setApiKey(value)
    if (res.ok) setValue('')
    else setError(res.error ?? 'Could not store the key.')
  }

  return (
    <section className="panel">
      <h2>Anthropic API key</h2>
      <p className="hint">
        Stored encrypted on this PC with the Windows keystore (Electron safeStorage). It stays in the main process and is
        never shown again after saving.
      </p>
      <p>
        Status:{' '}
        {key.source === 'stored' && <b className="ok-text">Key saved</b>}
        {key.source === 'env' && <b className="ok-text">Using ANTHROPIC_API_KEY from .env</b>}
        {key.source === 'none' && <b className="error-text">No key</b>}
      </p>
      <div className="row">
        <input
          type="password"
          value={value}
          placeholder="sk-ant-..."
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && value.trim() && void save()}
        />
        <button className="primary" disabled={!value.trim()} onClick={() => void save()}>
          Save key
        </button>
        {key.source === 'stored' && (
          <button className="ghost" onClick={() => void window.api.clearApiKey()}>
            Remove
          </button>
        )}
      </div>
      {error && <p className="error-text">{error}</p>}
    </section>
  )
}

/** Turns a keydown into an Electron accelerator such as "Control+Alt+A". */
function toAccelerator(e: KeyboardEvent): string | null {
  const mods: string[] = []
  if (e.ctrlKey) mods.push('Control')
  if (e.altKey) mods.push('Alt')
  if (e.shiftKey) mods.push('Shift')
  if (e.metaKey) mods.push('Super')
  let key: string | null = null
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3)
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5)
  else if (/^F\d{1,2}$/.test(e.code)) key = e.code
  else if (e.code.startsWith('Arrow')) key = e.code.slice(5)
  else if (['Space', 'Enter', 'Tab', 'Home', 'End', 'PageUp', 'PageDown', 'Insert', 'Delete'].includes(e.code)) key = e.code
  if (!key || mods.length === 0) return null
  return [...mods, key].join('+')
}

function HotkeyRow({ action }: { action: HotkeyAction }): ReactNode {
  const { settings, hotkeyErrors } = useApp()
  const [recording, setRecording] = useState(false)
  const failed = hotkeyErrors.includes(action)

  const onKeyDown = (e: KeyboardEvent): void => {
    e.preventDefault()
    if (e.key === 'Escape') {
      setRecording(false)
      return
    }
    const accelerator = toAccelerator(e)
    if (!accelerator) return
    setRecording(false)
    void window.api.updateSettings({ hotkeys: { ...settings.hotkeys, [action]: accelerator } })
  }

  return (
    <div className="hotkey">
      <span>{HOTKEY_LABELS[action]}</span>
      <button
        className={recording ? 'keycap recording' : 'keycap'}
        onClick={() => setRecording(true)}
        onBlur={() => setRecording(false)}
        onKeyDown={recording ? onKeyDown : undefined}
      >
        {recording ? 'Press keys...' : settings.hotkeys[action].replace(/\+/g, ' + ')}
      </button>
      {failed && <span className="error-text">In use by another app, pick a different one</span>}
    </div>
  )
}

export function SettingsTab(): ReactNode {
  const { settings, session } = useApp()
  const update = window.api.updateSettings

  return (
    <div className="settings">
      <ApiKeySection />

      <section className="panel">
        <h2>Transcription</h2>
        <p className="hint">
          Runs locally with faster-whisper. Bigger models are more accurate and slower. On a CPU, base.en is the fast
          choice. Model and language are fixed for the length of a session.
        </p>
        <div className="grid2">
          <div className="field">
            <label>Whisper model</label>
            <select
              value={settings.whisperModel}
              disabled={session.active}
              onChange={(e) => void update({ whisperModel: e.target.value })}
            >
              {WHISPER_MODELS.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Language</label>
            <select value={settings.language} disabled={session.active} onChange={(e) => void update({ language: e.target.value })}>
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>End-of-speech silence: {settings.silenceMs} ms</label>
            <input
              type="range"
              min={300}
              max={1500}
              step={50}
              value={settings.silenceMs}
              onChange={(e) => void update({ silenceMs: Number(e.target.value) })}
            />
            <span className="hint">Lower answers sooner but can cut a question at a pause.</span>
          </div>
        </div>
      </section>

      <section className="panel">
        <h2>Overlay</h2>
        <div className="grid2">
          <div className="field">
            <label>Background opacity: {Math.round(settings.overlayOpacity * 100)}%</label>
            <input
              type="range"
              min={0.2}
              max={1}
              step={0.05}
              value={settings.overlayOpacity}
              onChange={(e) => void update({ overlayOpacity: Number(e.target.value) })}
            />
          </div>
          <div className="field">
            <label>Answer text size: {settings.overlayFontSize}px</label>
            <input
              type="range"
              min={13}
              max={28}
              step={1}
              value={settings.overlayFontSize}
              onChange={(e) => void update({ overlayFontSize: Number(e.target.value) })}
            />
          </div>
        </div>
        <p className="hint">The overlay is excluded from screen capture, so it does not appear in a screen share.</p>
      </section>

      <section className="panel">
        <h2>Global hotkeys</h2>
        <p className="hint">Click a shortcut, then press the new combination (needs Ctrl, Alt or Shift). Esc cancels.</p>
        {HOTKEY_ACTIONS.map((a) => (
          <HotkeyRow key={a} action={a} />
        ))}
      </section>
    </div>
  )
}
