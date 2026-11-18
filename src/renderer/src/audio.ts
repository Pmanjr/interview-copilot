import type { AudioReport, Channel } from '@shared/types'

export type Source = 'system' | 'mic'

const CHANNEL: Record<Source, Channel> = { system: 'interviewer', mic: 'me' }

interface Active {
  stream: MediaStream
  src: MediaStreamAudioSourceNode
  node: AudioWorkletNode
}

/**
 * Captures system audio (loopback) and the microphone as two separate 16 kHz
 * mono PCM streams and forwards them to the main process.
 *
 * System audio comes from getDisplayMedia(): the main process answers that
 * request with WASAPI loopback, so it picks up whatever is playing on the
 * default output device, headphones included.
 */
class AudioCapture {
  readonly levels: Record<Source, number> = { system: 0, mic: 0 }
  private ctx: AudioContext | null = null
  private sink: GainNode | null = null
  private active = new Map<Source, Active>()
  private errors: Partial<Record<Source, string>> = {}
  private queue: Promise<void> = Promise.resolve()

  /** Bring capture in line with what is wanted. Calls are serialised. */
  sync(want: Record<Source, boolean>): Promise<void> {
    this.queue = this.queue.then(() => this.apply(want)).catch((err) => console.error('[audio]', err))
    return this.queue
  }

  private async apply(want: Record<Source, boolean>): Promise<void> {
    for (const source of ['system', 'mic'] as const) {
      if (want[source] && !this.active.has(source)) {
        try {
          await this.start(source)
          delete this.errors[source]
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err)
          console.error(`[audio] ${source} capture failed:`, reason)
          this.errors[source] = `${source === 'system' ? 'System audio' : 'Mic'}: ${reason}`
        }
      } else if (!want[source]) {
        this.stop(source)
        delete this.errors[source]
      }
    }
    if (this.active.size === 0 && this.ctx) {
      await this.ctx.close()
      this.ctx = null
      this.sink = null
    }
    this.report()
  }

  private async context(): Promise<AudioContext> {
    if (!this.ctx) {
      // The context resamples every source to 16 kHz, which is what the VAD and Whisper expect.
      this.ctx = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' })
      await this.ctx.audioWorklet.addModule('./pcm-worklet.js')
      // A muted path to the destination keeps the worklet nodes pulled.
      this.sink = this.ctx.createGain()
      this.sink.gain.value = 0
      this.sink.connect(this.ctx.destination)
    }
    if (this.ctx.state !== 'running') await this.ctx.resume()
    return this.ctx
  }

  private async start(source: Source): Promise<void> {
    let stream: MediaStream
    if (source === 'system') {
      // Video must be requested for getDisplayMedia to succeed; it is dropped straight away.
      stream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true })
      for (const track of stream.getVideoTracks()) {
        track.stop()
        stream.removeTrack(track)
      }
      if (stream.getAudioTracks().length === 0) throw new Error('no loopback audio track')
    } else {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
      })
    }

    const ctx = await this.context()
    const src = ctx.createMediaStreamSource(stream)
    const node = new AudioWorkletNode(ctx, 'pcm-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers'
    })
    const channel = CHANNEL[source]
    node.port.onmessage = (e: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
      this.levels[source] = e.data.rms
      window.api.sendAudio(channel, e.data.pcm)
    }
    src.connect(node)
    node.connect(this.sink!)
    stream.getAudioTracks()[0].addEventListener('ended', () => {
      if (this.active.get(source)?.stream !== stream) return
      this.stop(source)
      this.errors[source] = `${source === 'system' ? 'System audio' : 'Mic'} capture ended`
      this.report()
    })
    this.active.set(source, { stream, src, node })
  }

  private stop(source: Source): void {
    const a = this.active.get(source)
    if (!a) return
    this.active.delete(source)
    a.node.port.onmessage = null
    a.src.disconnect()
    a.node.disconnect()
    for (const track of a.stream.getTracks()) track.stop()
    this.levels[source] = 0
  }

  private report(): void {
    const state = (s: Source): AudioReport['system'] => (this.active.has(s) ? 'on' : this.errors[s] ? 'error' : 'off')
    const error = this.errors.system ?? this.errors.mic
    window.api.reportAudio({ system: state('system'), mic: state('mic'), error })
  }
}

export const capture = new AudioCapture()
