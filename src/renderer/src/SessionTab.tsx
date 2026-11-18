import { type ReactNode, useEffect, useRef, useState } from 'react'
import { ANSWER_FORMATS, MAX_INSTRUCTIONS_CHARS, MODELS, type Mode } from '@shared/types'
import { type Source, capture } from './audio'
import { useApp } from './store'
import { DebouncedTextarea, RichText, Segmented, Toggle, clock } from './ui'

const MODES: { id: Mode; label: string }[] = [
  { id: 'interview', label: 'Interview' },
  { id: 'call', label: 'Call' }
]

function LevelMeter({ source }: { source: Source }): ReactNode {
  const bar = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const id = window.setInterval(() => {
      // RMS is small for speech; scale it so normal speech fills most of the bar.
      const pct = Math.min(100, Math.sqrt(capture.levels[source]) * 220)
      if (bar.current) bar.current.style.width = `${pct}%`
    }, 80)
    return () => window.clearInterval(id)
  }, [source])
  return (
    <div className="meter">
      <div ref={bar} />
    </div>
  )
}

function ContextPanel(): ReactNode {
  const { context, settings, session } = useApp()
  const [error, setError] = useState<string | null>(null)
  const interview = settings.mode === 'interview'

  const pick = async (kind: 'cv' | 'doc'): Promise<void> => {
    setError(null)
    const res = await window.api.pickDocument(kind)
    if (!res.ok) setError(res.error ?? 'Could not read that file.')
  }

  return (
    <section className="panel context">
      <div className="row between">
        <h2>Session context</h2>
        <Segmented
          value={settings.mode}
          options={MODES}
          disabled={session.active}
          onChange={(mode) => void window.api.updateSettings({ mode })}
        />
      </div>
      <p className="hint">
        {interview
          ? 'Interview mode answers as you, grounded in your CV.'
          : 'Call mode gives general meeting help and does not use the CV.'}{' '}
        This context is cached on the API side, so repeat calls in a session are cheap.
      </p>
      {error && <div className="banner error">{error}</div>}

      {interview && (
        <div className="field">
          <label>CV (PDF or DOCX)</label>
          {context.cv ? (
            <div className="file">
              <span className="file-name">{context.cv.name}</span>
              <span className="dim">{context.cv.text.length.toLocaleString()} chars extracted</span>
              <button className="link" onClick={() => void pick('cv')}>
                Replace
              </button>
              <button className="link" onClick={() => void window.api.removeDocument('cv')}>
                Remove
              </button>
            </div>
          ) : (
            <button className="ghost" onClick={() => void pick('cv')}>
              Upload CV
            </button>
          )}
        </div>
      )}

      <div className="field">
        <label>{interview ? 'Job description' : 'Call brief (who, what, goal)'}</label>
        <DebouncedTextarea
          value={context.jobDescription}
          rows={7}
          placeholder={interview ? 'Paste the job description here' : 'What is this call about?'}
          onCommit={(jobDescription) => void window.api.updateContext({ jobDescription })}
        />
      </div>

      <div className="field">
        <label>Instructions and notes</label>
        <DebouncedTextarea
          value={context.instructions}
          rows={6}
          maxLength={MAX_INSTRUCTIONS_CHARS}
          placeholder="Anything the assistant should know or do: tone, points to push, salary range, stories to use..."
          onCommit={(instructions) => void window.api.updateContext({ instructions })}
        />
      </div>

      <div className="field">
        <label>Extra documents (PDF, TXT, MD)</label>
        {context.docs.map((doc, i) => (
          <div className="file" key={`${doc.name}-${i}`}>
            <span className="file-name">{doc.name}</span>
            <span className="dim">{doc.text.length.toLocaleString()} chars</span>
            <button className="link" onClick={() => void window.api.removeDocument('doc', i)}>
              Remove
            </button>
          </div>
        ))}
        <button className="ghost" onClick={() => void pick('doc')}>
          Add document
        </button>
      </div>
    </section>
  )
}

function LivePanel(): ReactNode {
  const app = useApp()
  const { settings, session, transcript, partials, answers } = app
  const [chat, setChat] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const other = settings.mode === 'interview' ? 'Interviewer' : 'Speaker'
  const latest = answers.find((a) => a.id === app.currentAnswerId)

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight })
  }, [transcript.length, partials.interviewer, partials.me])

  const send = (): void => {
    const text = chat.trim()
    if (!text) return
    setChat('')
    void window.api.chat(text)
  }

  return (
    <section className="panel live">
      <div className="controls">
        <div className="field inline">
          <label>Format</label>
          <Segmented
            value={settings.answerFormat}
            options={ANSWER_FORMATS}
            onChange={(answerFormat) => void window.api.updateSettings({ answerFormat })}
          />
        </div>
        <div className="field inline">
          <label>Model</label>
          <select value={settings.model} onChange={(e) => void window.api.updateSettings({ model: e.target.value as typeof settings.model })}>
            {MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
        <Toggle
          label="Auto Answer"
          checked={settings.autoAnswer}
          onChange={(autoAnswer) => void window.api.updateSettings({ autoAnswer })}
        />
      </div>

      <div className="sources">
        <div className="source">
          <Toggle
            label={`System audio (${other})`}
            checked={settings.systemAudio}
            onChange={(systemAudio) => void window.api.updateSettings({ systemAudio })}
          />
          <LevelMeter source="system" />
        </div>
        <div className="source">
          <Toggle label="Microphone (Me)" checked={settings.mic} onChange={(mic) => void window.api.updateSettings({ mic })} />
          <LevelMeter source="mic" />
        </div>
      </div>

      <h2>Live transcript</h2>
      <div className="transcript" ref={list}>
        {!session.active && transcript.length === 0 && (
          <p className="dim">Press Start session, then play or join your call. The transcript appears here.</p>
        )}
        {session.active && transcript.length === 0 && !partials.interviewer && !partials.me && (
          <p className="dim">Listening...</p>
        )}
        {transcript.map((e) => (
          <p key={e.id} className={`line ${e.channel}`}>
            <span className="time">{clock(e.ts)}</span>
            <b>{e.channel === 'me' ? 'Me' : other}</b>
            {e.text}
          </p>
        ))}
        {(['interviewer', 'me'] as const).map(
          (ch) =>
            partials[ch] && (
              <p key={ch} className={`line partial ${ch}`}>
                <span className="time" />
                <b>{ch === 'me' ? 'Me' : other}</b>
                {partials[ch]}
              </p>
            )
        )}
      </div>

      {latest && (
        <div className="latest">
          <div className="row between">
            <h2>Latest answer</h2>
            <span className="dim">
              {latest.kind}
              {latest.latencyMs !== undefined && `, first token ${(latest.latencyMs / 1000).toFixed(1)} s`}
            </span>
          </div>
          {latest.question && <p className="question">{latest.question}</p>}
          {latest.error ? <p className="error-text">{latest.error}</p> : <RichText text={latest.text} />}
        </div>
      )}

      <div className="chat">
        <input
          value={chat}
          placeholder="Ask the assistant something or give it an instruction"
          onChange={(e) => setChat(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && send()}
        />
        <button className="ghost" onClick={send}>
          Send
        </button>
        <button className="ghost" title={`Hotkey: ${settings.hotkeys.manualAnswer}`} onClick={() => void window.api.manualAnswer()}>
          Answer now
        </button>
        <button className="ghost" title={`Hotkey: ${settings.hotkeys.screenAnswer}`} onClick={() => void window.api.screenAnswer()}>
          Solve screen
        </button>
      </div>
    </section>
  )
}

export function SessionTab(): ReactNode {
  return (
    <div className="session-grid">
      <ContextPanel />
      <LivePanel />
    </div>
  )
}
