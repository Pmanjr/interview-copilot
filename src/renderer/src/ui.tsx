import { type ReactNode, useEffect, useRef, useState } from 'react'
import type { Pill, StatusPills as Pills } from '@shared/types'

export function StatusPill({ label, pill }: { label: string; pill: Pill }): ReactNode {
  return (
    <span className={`pill pill-${pill.level}`} title={`${label}: ${pill.text}`}>
      <span className="dot" />
      <b>{label}</b>
      <span className="pill-text">{pill.text}</span>
    </span>
  )
}

export function StatusPills({ status }: { status: Pills }): ReactNode {
  return (
    <div className="pills">
      <StatusPill label="Audio" pill={status.audio} />
      <StatusPill label="STT" pill={status.stt} />
      <StatusPill label="API" pill={status.api} />
    </div>
  )
}

/** **bold** and `code` inside a line. */
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <strong key={i}>{part.slice(2, -2)}</strong>
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return <code key={i}>{part.slice(1, -1)}</code>
    return part
  })
}

/**
 * Renders the small Markdown subset the answers use (bullets, bold, inline code,
 * fenced code) as React elements. Model output is never injected as HTML.
 */
export function RichText({ text }: { text: string }): ReactNode {
  const blocks: ReactNode[] = []
  const lines = text.split('\n')
  let bullets: ReactNode[] = []
  const flush = (): void => {
    if (bullets.length) blocks.push(<ul key={`u${blocks.length}`}>{bullets}</ul>)
    bullets = []
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.trimStart().startsWith('```')) {
      flush()
      const code: string[] = []
      i++
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) code.push(lines[i++])
      blocks.push(<pre key={`c${blocks.length}`}>{code.join('\n')}</pre>)
      continue
    }
    const bullet = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line)
    if (bullet) {
      bullets.push(<li key={i}>{inline(bullet[1])}</li>)
      continue
    }
    flush()
    if (line.trim()) blocks.push(<p key={`p${i}`}>{inline(line.replace(/^#+\s*/, ''))}</p>)
  }
  flush()
  return <div className="rich">{blocks}</div>
}

/** A textarea that keeps its own value while typing and commits after a pause. */
export function DebouncedTextarea(props: {
  value: string
  onCommit: (value: string) => void
  maxLength?: number
  placeholder?: string
  rows?: number
}): ReactNode {
  const [value, setValue] = useState(props.value)
  const focused = useRef(false)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => {
    if (!focused.current) setValue(props.value)
  }, [props.value])

  const commit = (v: string): void => {
    window.clearTimeout(timer.current)
    if (v !== props.value) props.onCommit(v)
  }

  return (
    <>
      <textarea
        value={value}
        rows={props.rows ?? 6}
        maxLength={props.maxLength}
        placeholder={props.placeholder}
        onFocus={() => (focused.current = true)}
        onBlur={() => {
          focused.current = false
          commit(value)
        }}
        onChange={(e) => {
          const v = e.target.value
          setValue(v)
          window.clearTimeout(timer.current)
          timer.current = window.setTimeout(() => commit(v), 600)
        }}
      />
      {props.maxLength !== undefined && (
        <div className="counter">
          {value.length.toLocaleString()} / {props.maxLength.toLocaleString()}
        </div>
      )}
    </>
  )
}

export function Segmented<T extends string>(props: {
  value: T
  options: readonly { id: T; label: string }[]
  onChange: (value: T) => void
  disabled?: boolean
}): ReactNode {
  return (
    <div className="segmented">
      {props.options.map((o) => (
        <button
          key={o.id}
          className={o.id === props.value ? 'on' : ''}
          disabled={props.disabled}
          onClick={() => props.onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Toggle(props: { checked: boolean; onChange: (v: boolean) => void; label: string }): ReactNode {
  return (
    <label className="toggle">
      <input type="checkbox" checked={props.checked} onChange={(e) => props.onChange(e.target.checked)} />
      <span className="track" />
      <span>{props.label}</span>
    </label>
  )
}

export const clock = (ts: number): string =>
  new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
