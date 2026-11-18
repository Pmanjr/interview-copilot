import { app } from 'electron'
import { type ChildProcess, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import WebSocket from 'ws'
import type { Channel, Pill } from '@shared/types'

export interface SttConfig {
  model: string
  language: string
  silenceMs: number
}

export interface SttFinal {
  channel: Channel
  text: string
  speechEndMs: number
  sttMs: number
  audioMs: number
}

type SidecarMessage =
  | { type: 'status'; state: 'idle' | 'loading' | 'ready' | 'error'; message?: string; model?: string; device?: string }
  | { type: 'speech_start'; channel: Channel }
  | { type: 'partial'; channel: Channel; text: string }
  | { type: 'discard'; channel: Channel }
  | { type: 'final'; channel: Channel; text: string; speech_end_ms: number; stt_ms: number; audio_ms: number }

interface SidecarEvents {
  status: [Pill]
  partial: [Channel, string]
  final: [SttFinal]
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo
      srv.close(() => resolve(port))
    })
  })
}

/**
 * Owns the Python STT process: spawns it, connects over a local WebSocket,
 * and restarts it with backoff if it dies.
 */
export class Sidecar extends EventEmitter<SidecarEvents> {
  private proc: ChildProcess | null = null
  private ws: WebSocket | null = null
  private stopping = false
  private restarts = 0
  private restartTimer: NodeJS.Timeout | null = null
  private config: SttConfig
  pill: Pill = { level: 'off', text: 'Starting' }

  constructor(config: SttConfig) {
    super()
    this.config = config
  }

  private setPill(pill: Pill): void {
    this.pill = pill
    this.emit('status', pill)
  }

  async start(): Promise<void> {
    this.stopping = false
    const root = app.getAppPath()
    const python =
      process.platform === 'win32'
        ? path.join(root, '.venv', 'Scripts', 'python.exe')
        : path.join(root, '.venv', 'bin', 'python')
    const script = path.join(root, 'sidecar', 'server.py')

    if (!fs.existsSync(python)) {
      this.setPill({ level: 'error', text: 'Python venv missing: run npm run setup' })
      return
    }

    const port = await freePort()
    this.setPill({ level: 'busy', text: 'Starting' })

    // Don't hand the API key to the child process; it has no use for it.
    const env: NodeJS.ProcessEnv = { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' }
    delete env.ANTHROPIC_API_KEY

    const proc = spawn(python, ['-u', script, '--port', String(port), '--watch-stdin'], {
      cwd: root,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    this.proc = proc
    proc.stdout?.on('data', (d: Buffer) => process.stdout.write(`[stt] ${d.toString().trimEnd()}\n`))
    proc.stderr?.on('data', (d: Buffer) => process.stderr.write(`[stt] ${d.toString().trimEnd()}\n`))
    proc.on('error', (err) => console.error('[stt] spawn error:', err.message))
    proc.on('exit', (code) => {
      if (this.proc !== proc) return
      this.proc = null
      this.ws?.terminate()
      this.ws = null
      if (this.stopping) return
      this.restarts += 1
      const delay = Math.min(1000 * 2 ** (this.restarts - 1), 10_000)
      console.error(`[stt] sidecar exited (code ${code}); restarting in ${delay} ms`)
      this.setPill({ level: 'error', text: `Crashed, restarting (${this.restarts})` })
      this.restartTimer = setTimeout(() => void this.start(), delay)
    })

    this.connect(proc, port, Date.now())
  }

  private connect(proc: ChildProcess, port: number, since: number): void {
    if (this.proc !== proc || this.stopping) return
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { perMessageDeflate: false })
    ws.on('open', () => {
      this.ws = ws
      this.sendConfig()
    })
    ws.on('message', (data, isBinary) => {
      if (isBinary) return
      try {
        this.onMessage(JSON.parse(data.toString()) as SidecarMessage)
      } catch (err) {
        console.error('[stt] bad message:', err)
      }
    })
    ws.on('error', () => {
      // Not listening yet (Python is still importing). Retry until it is.
      if (this.ws === ws || this.proc !== proc) return
      if (Date.now() - since > 90_000) {
        this.setPill({ level: 'error', text: 'Sidecar did not start' })
        proc.kill()
        return
      }
      setTimeout(() => this.connect(proc, port, since), 300)
    })
    ws.on('close', () => {
      if (this.ws === ws) this.ws = null
    })
  }

  private onMessage(msg: SidecarMessage): void {
    switch (msg.type) {
      case 'status':
        if (msg.state === 'ready') {
          this.restarts = 0
          this.setPill({ level: 'ok', text: msg.message || 'Ready' })
        } else if (msg.state === 'loading') {
          this.setPill({ level: 'busy', text: msg.message || 'Loading model' })
        } else if (msg.state === 'error') {
          this.setPill({ level: 'error', text: msg.message || 'Error' })
        }
        break
      case 'partial':
        this.emit('partial', msg.channel, msg.text)
        break
      case 'discard':
        this.emit('partial', msg.channel, '')
        break
      case 'final':
        this.emit('final', {
          channel: msg.channel,
          text: msg.text,
          speechEndMs: msg.speech_end_ms,
          sttMs: msg.stt_ms,
          audioMs: msg.audio_ms
        })
        break
      case 'speech_start':
        this.emit('partial', msg.channel, '...')
        break
    }
  }

  private sendJson(msg: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg))
  }

  private sendConfig(): void {
    const { model, language, silenceMs } = this.config
    // The ".en" models are English-only; use the multilingual sibling for other languages.
    const resolved = language !== 'en' && model.endsWith('.en') ? model.slice(0, -3) : model
    this.sendJson({ type: 'config', model: resolved, language, silence_ms: silenceMs, device: 'auto' })
  }

  configure(config: SttConfig): void {
    const changed =
      config.model !== this.config.model ||
      config.language !== this.config.language ||
      config.silenceMs !== this.config.silenceMs
    this.config = config
    if (changed) this.sendConfig()
  }

  /** channel byte + int16 PCM, 16 kHz mono. */
  sendAudio(channel: Channel, pcm: Uint8Array): void {
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    const frame = Buffer.allocUnsafe(pcm.byteLength + 1)
    frame[0] = channel === 'interviewer' ? 0 : 1
    frame.set(pcm, 1)
    ws.send(frame, { binary: true })
  }

  reset(): void {
    this.sendJson({ type: 'reset' })
  }

  stop(): void {
    this.stopping = true
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.ws?.close()
    this.ws = null
    this.proc?.kill()
    this.proc = null
  }
}
