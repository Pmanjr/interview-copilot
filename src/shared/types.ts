/** Types shared by the main process, the preload bridge and both renderer windows. */

export type Channel = 'interviewer' | 'me'
export type Mode = 'interview' | 'call'
export type AnswerFormat = 'bullets' | 'script_bullets' | 'script'
export type AnswerKind = 'auto' | 'manual' | 'chat' | 'screen'

export const MODELS = [
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5 (fastest)' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5 (detailed)' }
] as const
export type ModelId = (typeof MODELS)[number]['id']

export const ANSWER_FORMATS: { id: AnswerFormat; label: string }[] = [
  { id: 'bullets', label: 'Bullets' },
  { id: 'script_bullets', label: 'Script + bullets' },
  { id: 'script', label: 'Full script' }
]

export const WHISPER_MODELS = [
  'tiny.en',
  'base.en',
  'small.en',
  'medium.en',
  'large-v3-turbo',
  'large-v3'
] as const

export const LANGUAGES: { code: string; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'it', label: 'Italian' },
  { code: 'nl', label: 'Dutch' },
  { code: 'pl', label: 'Polish' },
  { code: 'tr', label: 'Turkish' },
  { code: 'ru', label: 'Russian' },
  { code: 'uk', label: 'Ukrainian' },
  { code: 'ar', label: 'Arabic' },
  { code: 'hi', label: 'Hindi' },
  { code: 'zh', label: 'Chinese' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' }
]

export const HOTKEY_ACTIONS = [
  'toggleOverlay',
  'manualAnswer',
  'screenAnswer',
  'toggleAuto',
  'clearAnswer',
  'scrollUp',
  'scrollDown'
] as const
export type HotkeyAction = (typeof HOTKEY_ACTIONS)[number]

export const HOTKEY_LABELS: Record<HotkeyAction, string> = {
  toggleOverlay: 'Show / hide overlay',
  manualAnswer: 'Answer last interviewer utterance',
  screenAnswer: 'Screenshot the screen and solve what is on it',
  toggleAuto: 'Toggle Auto Answer',
  clearAnswer: 'Clear current answer',
  scrollUp: 'Scroll answer up',
  scrollDown: 'Scroll answer down'
}

export const MAX_INSTRUCTIONS_CHARS = 20_000

export interface Bounds {
  x?: number
  y?: number
  width: number
  height: number
}

export interface Settings {
  mode: Mode
  answerFormat: AnswerFormat
  model: ModelId
  autoAnswer: boolean
  /** Capture system audio (the other side of the call) via loopback. */
  systemAudio: boolean
  /** Capture the microphone (me). */
  mic: boolean
  whisperModel: string
  /** ISO 639-1 code; one language per session. */
  language: string
  /** Silence that ends an utterance, in ms. */
  silenceMs: number
  /** Overlay background opacity, 0.2 to 1. */
  overlayOpacity: number
  overlayFontSize: number
  overlayBounds: Bounds
  hotkeys: Record<HotkeyAction, string>
}

export interface DocRef {
  name: string
  text: string
}

export interface SessionContext {
  cv: DocRef | null
  jobDescription: string
  instructions: string
  docs: DocRef[]
}

export interface TranscriptEntry {
  id: string
  channel: Channel
  text: string
  /** Epoch ms when the utterance ended. */
  ts: number
}

export interface AnswerEntry {
  id: string
  kind: AnswerKind
  /** The utterance or typed request this answers. */
  question: string
  text: string
  ts: number
  model: ModelId
  status: 'streaming' | 'done' | 'aborted' | 'error'
  error?: string
  /** End of speech (or trigger) to first token, in ms. */
  latencyMs?: number
}

export type PillLevel = 'ok' | 'busy' | 'warn' | 'error' | 'off'
export interface Pill {
  level: PillLevel
  text: string
}
export interface StatusPills {
  audio: Pill
  stt: Pill
  api: Pill
}

export interface KeyStatus {
  hasKey: boolean
  source: 'stored' | 'env' | 'none'
}

export interface SessionState {
  active: boolean
  startedAt: number
}

export interface AppSnapshot {
  settings: Settings
  context: SessionContext
  key: KeyStatus
  status: StatusPills
  session: SessionState
  transcript: TranscriptEntry[]
  answers: AnswerEntry[]
  partials: Record<Channel, string>
  /** Hotkeys that could not be registered (already taken by another app). */
  hotkeyErrors: HotkeyAction[]
}

export type AppEvent =
  | { type: 'settings'; settings: Settings; hotkeyErrors: HotkeyAction[] }
  | { type: 'context'; context: SessionContext }
  | { type: 'key'; key: KeyStatus }
  | { type: 'status'; status: StatusPills }
  | { type: 'session'; session: SessionState }
  | { type: 'reset' }
  | { type: 'partial'; channel: Channel; text: string }
  | { type: 'final'; entry: TranscriptEntry }
  | { type: 'answer:start'; answer: AnswerEntry }
  | { type: 'answer:delta'; id: string; delta: string }
  | { type: 'answer:end'; answer: AnswerEntry }
  | { type: 'answer:clear' }
  | { type: 'answer:scroll'; dir: 1 | -1 }

export interface AudioReport {
  system: 'off' | 'on' | 'error'
  mic: 'off' | 'on' | 'error'
  error?: string
}

export interface SessionSummary {
  id: string
  startedAt: number
  endedAt: number
  mode: Mode
  utterances: number
  answers: number
}

/** The API exposed to renderers on `window.api`. */
export interface Api {
  snapshot(): Promise<AppSnapshot>
  onEvent(cb: (evt: AppEvent) => void): () => void

  updateSettings(patch: Partial<Settings>): Promise<void>
  setApiKey(key: string): Promise<{ ok: boolean; error?: string }>
  clearApiKey(): Promise<void>

  updateContext(patch: Partial<Pick<SessionContext, 'jobDescription' | 'instructions'>>): Promise<void>
  pickDocument(kind: 'cv' | 'doc'): Promise<{ ok: boolean; error?: string }>
  removeDocument(kind: 'cv' | 'doc', index?: number): Promise<void>

  startSession(): Promise<void>
  endSession(): Promise<{ saved?: string }>
  sendAudio(channel: Channel, pcm: ArrayBuffer): void
  reportAudio(report: AudioReport): void

  manualAnswer(): Promise<void>
  /** Screenshots the display under the cursor and answers what is on it. */
  screenAnswer(): Promise<void>
  chat(text: string): Promise<void>
  clearAnswer(): Promise<void>

  listSessions(): Promise<SessionSummary[]>
  readSession(id: string): Promise<string>
  openSessionsFolder(): Promise<void>

  toggleOverlay(): Promise<void>
  overlayBounds(): Promise<Bounds>
  overlayResize(width: number, height: number): void
  /** Moves the overlay. Size is passed along so the window keeps it exactly. */
  overlayMove(bounds: Required<Bounds>): void
}
