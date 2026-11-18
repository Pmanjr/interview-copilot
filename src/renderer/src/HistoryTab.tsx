import { type ReactNode, useEffect, useState } from 'react'
import type { SessionSummary } from '@shared/types'

export function HistoryTab(): ReactNode {
  const [sessions, setSessions] = useState<SessionSummary[] | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [markdown, setMarkdown] = useState('')

  useEffect(() => {
    void window.api.listSessions().then(setSessions)
  }, [])

  const open = async (id: string): Promise<void> => {
    setSelected(id)
    setMarkdown(await window.api.readSession(id))
  }

  return (
    <div className="history">
      <section className="panel history-list">
        <div className="row between">
          <h2>Saved sessions</h2>
          <button className="link" onClick={() => void window.api.openSessionsFolder()}>
            Open folder
          </button>
        </div>
        {sessions?.length === 0 && <p className="dim">Nothing saved yet. Sessions are saved when you press End session.</p>}
        {sessions?.map((s) => (
          <button key={s.id} className={s.id === selected ? 'session-item on' : 'session-item'} onClick={() => void open(s.id)}>
            <b>{new Date(s.startedAt).toLocaleString()}</b>
            <span className="dim">
              {s.mode}, {Math.max(1, Math.round((s.endedAt - s.startedAt) / 60_000))} min, {s.answers} answers, {s.utterances}{' '}
              utterances
            </span>
          </button>
        ))}
      </section>
      <section className="panel history-view">
        {selected ? <pre className="markdown">{markdown}</pre> : <p className="dim">Pick a session to read it.</p>}
      </section>
    </div>
  )
}
