import Anthropic from '@anthropic-ai/sdk'
import { randomUUID } from 'node:crypto'
import type {
  AnswerEntry,
  AnswerKind,
  AppEvent,
  Channel,
  ModelId,
  Pill,
  SessionContext,
  SessionState,
  Settings,
  TranscriptEntry
} from '@shared/types'
import { NO_QUESTION, buildSystem, buildUserMessage } from './prompt'
import type { SttFinal } from './sidecar'

interface Deps {
  settings(): Settings
  context(): SessionContext
  apiKey(): string | null
  emit(evt: AppEvent): void
  onPill(pill: Pill): void
}

interface Flight {
  seq: number
  abort(): void
}

/** Spoken answers are short; the headroom is for full code solutions. */
const MAX_TOKENS = 4000
/** Thinking tokens count against the cap, so screenshot answers get more room. */
const SCREEN_MAX_TOKENS = 12_000
/**
 * Segments separated by a pause shorter than this are one turn (someone pausing
 * mid-question). A longer pause starts a new turn; older speech then reaches the
 * model as conversation history, not as part of the utterance to answer.
 */
const MERGE_PAUSE_MS = 2500
/** Stop merging older segments in once the turn is this long. */
const MERGE_MAX_WORDS = 120

/**
 * Thinking is switched off for the lowest time to first token: the answers are
 * short and the user is waiting on them live. Haiku 5.5 accepts "disabled";
 * Sonnet 5.5 rejects that and uses "between_tools" for the same effect.
 */
function thinkingFor(model: ModelId): Anthropic.ThinkingConfigParam {
  return model === 'claude-haiku-5-5' ? { type: 'disabled' } : { type: 'between_tools' }
}

function words(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length
}

function describeError(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError) return 'Invalid API key. Check it in Settings.'
  if (err instanceof Anthropic.PermissionDeniedError) return 'This API key is not allowed to use that model.'
  if (err instanceof Anthropic.NotFoundError) return 'Model not found for this API key.'
  if (err instanceof Anthropic.RateLimitError) return 'Rate limited by the API. Try again in a moment.'
  if (err instanceof Anthropic.APIConnectionError) return 'Network error reaching the API.'
  if (err instanceof Anthropic.APIError) return `API error ${err.status ?? ''}: ${err.message}`.trim()
  return err instanceof Error ? err.message : String(err)
}

/** Holds the live session (transcript, answers) and talks to Claude. */
export class Engine {
  transcript: TranscriptEntry[] = []
  answers: AnswerEntry[] = []
  partials: Record<Channel, string> = { interviewer: '', me: '' }
  session: SessionState = { active: false, startedAt: 0 }
  pill: Pill = { level: 'off', text: 'Idle' }

  /** Transcript index where the current, not yet answered, interviewer turn starts. */
  private turnStart = 0
  /** Start time of each utterance, by transcript entry id. */
  private startedAt = new Map<string, number>()
  private flights = new Map<string, Flight>()
  private seq = 0
  private lastError: string | null = null
  private cached: { key: string; client: Anthropic } | null = null

  constructor(private deps: Deps) {
    this.refreshPill()
  }

  private client(key: string): Anthropic {
    if (this.cached?.key !== key) this.cached = { key, client: new Anthropic({ apiKey: key, maxRetries: 1 }) }
    return this.cached.client
  }

  refreshPill(): void {
    let pill: Pill
    if (!this.deps.apiKey()) pill = { level: 'warn', text: 'No key' }
    else if (this.flights.size > 0) pill = { level: 'busy', text: 'Answering' }
    else if (this.lastError) pill = { level: 'error', text: this.lastError }
    else pill = { level: 'ok', text: 'Ready' }
    this.pill = pill
    this.deps.onPill(pill)
  }

  // ---- session -------------------------------------------------------------

  start(): void {
    this.abortAll()
    this.transcript = []
    this.answers = []
    this.partials = { interviewer: '', me: '' }
    this.turnStart = 0
    this.startedAt.clear()
    this.lastError = null
    this.session = { active: true, startedAt: Date.now() }
    this.deps.emit({ type: 'reset' })
    this.deps.emit({ type: 'session', session: this.session })
    this.refreshPill()
    void this.prewarm()
  }

  end(): { transcript: TranscriptEntry[]; answers: AnswerEntry[]; startedAt: number } {
    this.abortAll()
    const result = { transcript: this.transcript, answers: this.answers, startedAt: this.session.startedAt }
    this.session = { active: false, startedAt: 0 }
    this.partials = { interviewer: '', me: '' }
    this.deps.emit({ type: 'session', session: this.session })
    return result
  }

  /**
   * Writes the static prefix (instructions + CV + job description + notes) to the
   * prompt cache before the first question, so that question is not the slow one.
   * max_tokens 0 runs no generation and bills no output.
   */
  private async prewarm(): Promise<void> {
    const key = this.deps.apiKey()
    if (!key) return
    const settings = this.deps.settings()
    const t0 = Date.now()
    try {
      const res = await this.client(key).messages.create({
        model: settings.model,
        max_tokens: 0,
        thinking: thinkingFor(settings.model),
        system: buildSystem(settings.mode, this.deps.context()),
        messages: [{ role: 'user', content: 'warm-up' }]
      })
      const u = res.usage
      console.log(
        `[api] cache pre-warm ${Date.now() - t0} ms | written ${u.cache_creation_input_tokens ?? 0} tok, read ${u.cache_read_input_tokens ?? 0} tok`
      )
      this.lastError = null
    } catch (err) {
      this.lastError = describeError(err)
      console.error('[api] pre-warm failed:', this.lastError)
    }
    this.refreshPill()
  }

  // ---- transcript ----------------------------------------------------------

  onPartial(channel: Channel, text: string): void {
    if (!this.session.active) return
    this.partials[channel] = text
    this.deps.emit({ type: 'partial', channel, text })
  }

  onFinal(final: SttFinal): void {
    if (!this.session.active) return
    const receivedAt = Date.now()
    const text = final.text.trim()
    this.partials[final.channel] = ''
    this.deps.emit({ type: 'partial', channel: final.channel, text: '' })
    if (!text) return

    const entry: TranscriptEntry = { id: randomUUID(), channel: final.channel, text, ts: final.speechEndMs }
    this.transcript.push(entry)
    this.startedAt.set(entry.id, final.speechEndMs - final.audioMs)
    this.deps.emit({ type: 'final', entry })

    if (final.channel === 'interviewer' && this.deps.settings().autoAnswer) {
      void this.answer('auto', { speechEndMs: final.speechEndMs, sttMs: final.sttMs, receivedAt })
    }
  }

  /**
   * The interviewer's current turn: their trailing segments since the last answered
   * point, merged when only a short pause separates them. A pause mid-question
   * splits it into several VAD segments, and the model needs the whole thing.
   */
  private latestTurn(fallbackToLast: boolean): { text: string; startIdx: number } | null {
    const t = this.transcript
    const parts: string[] = []
    let startIdx = t.length
    let nextStart: number | null = null
    let count = 0
    for (let i = t.length - 1; i >= this.turnStart; i--) {
      const e = t[i]
      if (e.channel === 'me') {
        if (words(e.text) > 3) break // I replied, so what came before is already handled
        continue
      }
      if (nextStart !== null && (nextStart - e.ts > MERGE_PAUSE_MS || count >= MERGE_MAX_WORDS)) break
      parts.unshift(e.text)
      count += words(e.text)
      startIdx = i
      nextStart = this.startedAt.get(e.id) ?? e.ts
    }
    if (parts.length) return { text: parts.join(' '), startIdx }
    if (fallbackToLast) {
      for (let i = t.length - 1; i >= 0; i--) {
        if (t[i].channel === 'interviewer') return { text: t[i].text, startIdx: i }
      }
    }
    return null
  }

  // ---- answers -------------------------------------------------------------

  private abortAll(): void {
    for (const f of this.flights.values()) f.abort()
  }

  private notice(kind: AnswerKind, question: string, message: string): void {
    const entry: AnswerEntry = {
      id: randomUUID(),
      kind,
      question,
      text: '',
      ts: Date.now(),
      model: this.deps.settings().model,
      status: 'error',
      error: message
    }
    this.deps.emit({ type: 'answer:start', answer: entry })
    this.deps.emit({ type: 'answer:end', answer: entry })
  }

  clear(): void {
    this.abortAll()
    this.deps.emit({ type: 'answer:clear' })
  }

  async answer(
    kind: AnswerKind,
    opts: { chatText?: string; image?: string; speechEndMs?: number; sttMs?: number; receivedAt?: number } = {}
  ): Promise<void> {
    const settings = this.deps.settings()
    const upto = this.transcript.length

    let question: string
    let history: TranscriptEntry[]
    if (kind === 'chat') {
      question = (opts.chatText ?? '').trim()
      if (!question) return
      history = this.transcript
    } else if (kind === 'screen') {
      if (!opts.image) return
      question = 'Screenshot of my screen'
      history = this.transcript
    } else {
      const turn = this.latestTurn(kind === 'manual')
      if (!turn) {
        if (kind === 'manual') this.notice(kind, '', 'Nothing to answer yet: no speech from the other side has been transcribed.')
        return
      }
      question = turn.text
      history = this.transcript.slice(0, turn.startIdx)
    }

    const key = this.deps.apiKey()
    if (!key) {
      if (kind !== 'auto') this.notice(kind, question, 'No API key. Add one in Settings.')
      this.refreshPill()
      return
    }

    const id = randomUUID()
    const seq = ++this.seq
    const entry: AnswerEntry = { id, kind, question, text: '', ts: Date.now(), model: settings.model, status: 'streaming' }
    const triggeredAt = Date.now()

    // An auto answer stays hidden until the model's first tokens show it is not
    // NO_QUESTION. That way "mm-hm" from the interviewer never wipes the answer
    // I'm reading. Once shown, an answer replaces any older one still streaming.
    let shown = false
    const show = (): void => {
      if (shown) return
      shown = true
      for (const f of this.flights.values()) if (f.seq < seq) f.abort()
      this.answers.push(entry)
      this.deps.emit({ type: 'answer:start', answer: { ...entry } })
    }

    const text = buildUserMessage({
      kind,
      mode: settings.mode,
      format: settings.answerFormat,
      question,
      transcript: history,
      answers: this.answers
    })
    const content: Anthropic.ContentBlockParam[] = [{ type: 'text', text }]
    if (opts.image) {
      content.unshift({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: opts.image } })
    }
    // Screenshots are mostly coding problems, where a wrong answer costs more than
    // a slower one, so the model is allowed to think there. Spoken answers stay fast.
    const screen = kind === 'screen'
    const stream = this.client(key).messages.stream({
      model: settings.model,
      max_tokens: screen ? SCREEN_MAX_TOKENS : MAX_TOKENS,
      thinking: screen ? { type: 'adaptive' } : thinkingFor(settings.model),
      output_config: { effort: screen || settings.model !== 'claude-haiku-5-5' ? 'medium' : 'low' },
      system: buildSystem(settings.mode, this.deps.context()),
      messages: [{ role: 'user', content }]
    })
    this.flights.set(id, { seq, abort: () => stream.abort() })
    if (kind !== 'auto') show()
    this.refreshPill()

    let pending = ''
    let sawFirstToken = false
    let noQuestion = false

    stream.on('text', (delta) => {
      if (!sawFirstToken) {
        sawFirstToken = true
        const now = Date.now()
        if (opts.speechEndMs !== undefined && opts.receivedAt !== undefined) {
          const total = now - opts.speechEndMs
          const toTranscript = opts.receivedAt - opts.speechEndMs
          entry.latencyMs = total
          console.log(
            `[latency] ${kind} ${settings.model} | speech end -> transcript ${toTranscript} ms ` +
              `(silence wait ~${settings.silenceMs} + whisper ${opts.sttMs ?? '?'}) | ` +
              `transcript -> first token ${now - opts.receivedAt} ms | TOTAL speech end -> first token ${total} ms`
          )
        } else {
          entry.latencyMs = now - triggeredAt
          console.log(`[latency] ${kind} ${settings.model} | trigger -> first token ${entry.latencyMs} ms`)
        }
      }
      if (shown) {
        entry.text += delta
        this.deps.emit({ type: 'answer:delta', id, delta })
        return
      }
      pending += delta
      const head = pending.trimStart()
      if (head.length < NO_QUESTION.length) {
        if (NO_QUESTION.startsWith(head)) return // could still be NO_QUESTION, keep waiting
      } else if (head.startsWith(NO_QUESTION)) {
        noQuestion = true
        stream.abort()
        return
      }
      show()
      entry.text = head
      this.deps.emit({ type: 'answer:delta', id, delta: head })
    })

    try {
      const message = await stream.finalMessage()
      const u = message.usage
      console.log(
        `[api] ${kind} done | in ${u.input_tokens} tok, cache read ${u.cache_read_input_tokens ?? 0}, ` +
          `cache write ${u.cache_creation_input_tokens ?? 0}, out ${u.output_tokens} | stop ${message.stop_reason}`
      )
      this.lastError = null
      if (!shown) {
        console.log(`[api] ${kind}: no question detected`)
        return
      }
      if (message.stop_reason === 'refusal') {
        entry.status = 'error'
        entry.error = 'The model declined to answer this one.'
      } else {
        entry.status = 'done'
        if (kind === 'auto' || kind === 'manual') this.turnStart = Math.max(this.turnStart, upto)
      }
      this.deps.emit({ type: 'answer:end', answer: { ...entry } })
    } catch (err) {
      if (err instanceof Anthropic.APIUserAbortError) {
        if (noQuestion) console.log(`[api] ${kind}: no question detected`)
        if (shown) {
          entry.status = entry.text ? 'aborted' : 'error'
          if (!entry.text) entry.error = 'Cancelled.'
          this.deps.emit({ type: 'answer:end', answer: { ...entry } })
        }
        return
      }
      this.lastError = describeError(err)
      console.error(`[api] ${kind} failed:`, this.lastError)
      if (kind !== 'auto') show()
      if (shown) {
        entry.status = 'error'
        entry.error = this.lastError
        this.deps.emit({ type: 'answer:end', answer: { ...entry } })
      }
    } finally {
      this.flights.delete(id)
      this.refreshPill()
    }
  }
}
