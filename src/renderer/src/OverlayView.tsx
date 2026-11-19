import { type CSSProperties, type PointerEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import { ANSWER_FORMATS, type AnswerFormat, type Bounds } from '@shared/types'
import { onScroll, useApp } from './store'
import { RichText, clock } from './ui'

/** Bottom-right grip. Transparent windows have no native resize border on Windows. */
function ResizeGrip(): ReactNode {
  const drag = useRef<{ x: number; y: number; w: number; h: number } | null>(null)

  const down = async (e: PointerEvent<HTMLDivElement>): Promise<void> => {
    e.currentTarget.setPointerCapture(e.pointerId)
    const { screenX, screenY } = e
    const b = await window.api.overlayBounds()
    drag.current = { x: screenX, y: screenY, w: b.width, h: b.height }
  }
  const move = (e: PointerEvent<HTMLDivElement>): void => {
    const d = drag.current
    if (d) window.api.overlayResize(d.w + e.screenX - d.x, d.h + e.screenY - d.y)
  }
  const up = (): void => {
    drag.current = null
  }

  return (
    <div
      className="grip"
      title="Drag to resize"
      onPointerDown={(e) => void down(e)}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    />
  )
}

/**
 * Pointer handlers that drag the whole window. Used on the top bar; presses on
 * the bar's buttons and sliders are left alone.
 */
function useWindowDrag(): {
  onPointerDown: (e: PointerEvent<HTMLDivElement>) => void
  onPointerMove: (e: PointerEvent<HTMLDivElement>) => void
  onPointerUp: () => void
  onPointerCancel: () => void
} {
  const drag = useRef<{ x: number; y: number; bounds: Required<Bounds> } | null>(null)
  const end = (): void => {
    drag.current = null
  }
  return {
    onPointerDown: (e) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('.ov-actions')) return
      e.currentTarget.setPointerCapture(e.pointerId)
      const { screenX, screenY } = e
      void window.api.overlayBounds().then((b) => {
        drag.current = { x: screenX, y: screenY, bounds: { x: b.x ?? 0, y: b.y ?? 0, width: b.width, height: b.height } }
      })
    },
    onPointerMove: (e) => {
      const d = drag.current
      if (!d) return
      window.api.overlayMove({ ...d.bounds, x: d.bounds.x + e.screenX - d.x, y: d.bounds.y + e.screenY - d.y })
    },
    onPointerUp: end,
    onPointerCancel: end
  }
}

export function OverlayView(): ReactNode {
  const app = useApp()
  const { settings, status, answers, transcript, partials, session } = app
  const [panel, setPanel] = useState<'none' | 'transcript' | 'history'>('none')
  const [viewId, setViewId] = useState<string | null>(null)
  const [chat, setChat] = useState('')
  const body = useRef<HTMLDivElement>(null)
  const windowDrag = useWindowDrag()
  const other = settings.mode === 'interview' ? 'Interviewer' : 'Speaker'

  // A new answer always takes over from whatever older one was being re-read.
  useEffect(() => {
    setViewId(null)
    body.current?.scrollTo({ top: 0 })
  }, [app.currentAnswerId])

  useEffect(
    () =>
      onScroll((dir) => {
        const el = body.current
        el?.scrollBy({ top: dir * Math.max(80, el.clientHeight * 0.6), behavior: 'smooth' })
      }),
    []
  )

  const answer = answers.find((a) => a.id === (viewId ?? app.currentAnswerId))
  const past = answers.filter((a) => a.text).reverse()

  // Step back and forth through the answers given so far.
  const ordered = answers.filter((a) => a.text)
  const position = answer ? ordered.findIndex((a) => a.id === answer.id) : ordered.length
  const step = (dir: 1 | -1): void => {
    const next = ordered[position + dir]
    if (next) setViewId(next.id)
  }

  const send = (): void => {
    const text = chat.trim()
    if (!text) return
    setChat('')
    void window.api.chat(text)
  }

  const style = {
    '--bg-alpha': String(settings.overlayOpacity),
    '--answer-size': `${settings.overlayFontSize}px`
  } as CSSProperties

  return (
    <div className="overlay" style={style}>
      <div className="ov-bar" {...windowDrag}>
        <span className="ov-move" title="Drag here to move the overlay">
          Move
        </span>
        <div className="ov-dots" title={`Audio: ${status.audio.text}\nSTT: ${status.stt.text}\nAPI: ${status.api.text}`}>
          {(['audio', 'stt', 'api'] as const).map((k) => (
            <span key={k} className={`ov-dot pill-${status[k].level}`}>
              <span className="dot" />
              {k === 'audio' ? 'Audio' : k === 'stt' ? 'STT' : 'API'}
            </span>
          ))}
        </div>
        <div className="ov-actions">
          <button
            className={settings.autoAnswer ? 'chip on' : 'chip'}
            title={`Toggle Auto Answer (${settings.hotkeys.toggleAuto})`}
            onClick={() => void window.api.updateSettings({ autoAnswer: !settings.autoAnswer })}
          >
            Auto {settings.autoAnswer ? 'on' : 'off'}
          </button>
          <select
            className="chip"
            value={settings.answerFormat}
            title="Answer format"
            onChange={(e) => void window.api.updateSettings({ answerFormat: e.target.value as AnswerFormat })}
          >
            {ANSWER_FORMATS.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
          <button className="chip" title={`Answer now (${settings.hotkeys.manualAnswer})`} onClick={() => void window.api.manualAnswer()}>
            Answer
          </button>
          <button className="chip" title={`Screenshot and solve (${settings.hotkeys.screenAnswer})`} onClick={() => void window.api.screenAnswer()}>
            Screen
          </button>
          <button className="chip" title={`Clear (${settings.hotkeys.clearAnswer})`} onClick={() => void window.api.clearAnswer()}>
            Clear
          </button>
          <input
            className="ov-opacity"
            type="range"
            min={0.2}
            max={1}
            step={0.05}
            value={settings.overlayOpacity}
            title="Opacity"
            onChange={(e) => void window.api.updateSettings({ overlayOpacity: Number(e.target.value) })}
          />
          <button className="chip" title={`Hide (${settings.hotkeys.toggleOverlay})`} onClick={() => void window.api.toggleOverlay()}>
            Hide
          </button>
        </div>
      </div>

      <div className="ov-body" ref={body}>
        {answer ? (
          <>
            {answer.question && (
              <p className="ov-question">
                {viewId && <span className="tag">earlier</span>}
                {answer.question}
              </p>
            )}
            {answer.error ? (
              <p className="error-text">{answer.error}</p>
            ) : (
              <div className="ov-answer">
                <RichText text={answer.text} />
                {answer.status === 'streaming' && <span className="caret" />}
              </div>
            )}
          </>
        ) : (
          <div className="ov-empty">
            <p className="dim">
              {session.active
                ? settings.autoAnswer
                  ? 'Listening. Answers appear here when a question is asked.'
                  : `Auto Answer is off. Press ${settings.hotkeys.manualAnswer} to answer the last thing said.`
                : 'No session running. Press Start session in the main window.'}
            </p>
            {partials.interviewer && (
              <p className="ov-partial">
                <b>{other}</b>
                {partials.interviewer}
              </p>
            )}
          </div>
        )}
      </div>

      {panel === 'transcript' && (
        <div className="ov-panel">
          {transcript.length === 0 && <p className="dim">Nothing transcribed yet.</p>}
          {transcript.slice(-30).map((e) => (
            <p key={e.id} className={`line ${e.channel}`}>
              <b>{e.channel === 'me' ? 'Me' : other}</b>
              {e.text}
            </p>
          ))}
          {partials.interviewer && (
            <p className="line partial interviewer">
              <b>{other}</b>
              {partials.interviewer}
            </p>
          )}
        </div>
      )}
      {panel === 'history' && (
        <div className="ov-panel">
          {past.length === 0 && <p className="dim">No answers yet.</p>}
          {past.map((a) => (
            <button key={a.id} className="ov-hist" onClick={() => setViewId(a.id)}>
              <span className="time">{clock(a.ts)}</span>
              {a.question || a.text.slice(0, 80)}
            </button>
          ))}
        </div>
      )}

      <div className="ov-foot">
        <button className={panel === 'transcript' ? 'chip on' : 'chip'} onClick={() => setPanel(panel === 'transcript' ? 'none' : 'transcript')}>
          Transcript
        </button>
        <button className={panel === 'history' ? 'chip on' : 'chip'} onClick={() => setPanel(panel === 'history' ? 'none' : 'history')}>
          History
        </button>
        <input
          className="ov-chat"
          value={chat}
          placeholder="Ask or instruct..."
          onChange={(e) => setChat(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && send()}
        />
        {ordered.length > 1 && (
          <span className="ov-nav">
            <button className="chip" title="Previous answer" disabled={position <= 0} onClick={() => step(-1)}>
              &lt;
            </button>
            <span className="dim">
              {Math.min(position + 1, ordered.length)}/{ordered.length}
            </span>
            <button className="chip" title="Next answer" disabled={position >= ordered.length - 1} onClick={() => step(1)}>
              &gt;
            </button>
          </span>
        )}
        {answer?.latencyMs !== undefined && <span className="dim ov-latency">{(answer.latencyMs / 1000).toFixed(1)} s</span>}
      </div>
      <ResizeGrip />
    </div>
  )
}
