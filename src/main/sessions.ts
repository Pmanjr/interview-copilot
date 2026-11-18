import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { AnswerEntry, Mode, ModelId, SessionSummary, TranscriptEntry } from '@shared/types'
import { otherSpeaker } from './prompt'

export interface SessionRecord {
  id: string
  startedAt: number
  endedAt: number
  mode: Mode
  model: ModelId
  transcript: TranscriptEntry[]
  answers: AnswerEntry[]
}

/** `<repo>/sessions` when run from source (git-ignored); the user data folder when packaged. */
export function sessionsDir(): string {
  const dir = path.join(app.isPackaged ? app.getPath('userData') : app.getAppPath(), 'sessions')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

const pad = (n: number): string => String(n).padStart(2, '0')
const time = (ts: number): string => {
  const d = new Date(ts)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}
const stamp = (ts: number): string => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`
}

function toMarkdown(rec: SessionRecord): string {
  const other = otherSpeaker(rec.mode)
  const minutes = Math.max(1, Math.round((rec.endedAt - rec.startedAt) / 60_000))
  const out: string[] = [
    `# ${rec.mode === 'interview' ? 'Interview' : 'Call'} session, ${new Date(rec.startedAt).toLocaleString()}`,
    '',
    `- Duration: about ${minutes} min`,
    `- Model: ${rec.model}`,
    '',
    '## Questions and answers',
    ''
  ]
  if (rec.answers.length === 0) out.push('_No answers were generated._', '')
  rec.answers.forEach((a, i) => {
    out.push(`### ${i + 1}. [${time(a.ts)}] (${a.kind})`, '', `> ${a.question.replace(/\n/g, '\n> ')}`, '', a.text.trim(), '')
  })
  out.push('## Transcript', '')
  if (rec.transcript.length === 0) out.push('_Nothing was transcribed._')
  for (const e of rec.transcript) {
    out.push(`**[${time(e.ts)}] ${e.channel === 'me' ? 'Me' : other}:** ${e.text}`, '')
  }
  return out.join('\n')
}

/** Writes <id>.json and <id>.md. Returns the Markdown path, or null if there was nothing to save. */
export function saveSession(input: Omit<SessionRecord, 'id' | 'endedAt'>): string | null {
  const answers = input.answers.filter((a) => a.text.trim())
  if (input.transcript.length === 0 && answers.length === 0) return null
  const rec: SessionRecord = { ...input, answers, id: `${stamp(input.startedAt)}_${input.mode}`, endedAt: Date.now() }
  const base = path.join(sessionsDir(), rec.id)
  fs.writeFileSync(`${base}.json`, JSON.stringify(rec, null, 2), 'utf8')
  fs.writeFileSync(`${base}.md`, toMarkdown(rec), 'utf8')
  return `${base}.md`
}

export function listSessions(): SessionSummary[] {
  const dir = sessionsDir()
  const out: SessionSummary[] = []
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as SessionRecord
      out.push({
        id: rec.id,
        startedAt: rec.startedAt,
        endedAt: rec.endedAt,
        mode: rec.mode,
        utterances: rec.transcript.length,
        answers: rec.answers.length
      })
    } catch {
      // Skip files that are not session records.
    }
  }
  return out.sort((a, b) => b.startedAt - a.startedAt)
}

export function readSessionMarkdown(id: string): string {
  if (!/^[\w-]+$/.test(id)) throw new Error('Invalid session id')
  return fs.readFileSync(path.join(sessionsDir(), `${id}.md`), 'utf8')
}
